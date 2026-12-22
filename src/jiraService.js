import api, { route } from '@forge/api';
import {
  normalizeNode,
  normalizeLinks,
  traverseBlocks,
  evaluateRules,
  calculateRisk,
  simulate,
  rankRemediations,
  RULE_META
} from './engine.js';

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const ISSUE_FIELDS = [
  'summary',
  'status',
  'priority',
  'assignee',
  'project',
  'issuetype',
  'labels',
  'components',
  'issuelinks',
  'fixVersions',
  'updated'
].join(',');

export function assertValidIssueKey(issueKey) {
  const key = String(issueKey || '').trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) {
    throw new Error(`Invalid Jira issue key: "${issueKey}"`);
  }
  return key;
}

async function fetchIssueAsUser(issueKey) {
  const response = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${issueKey}?fields=${ISSUE_FIELDS}`, {
      headers: { Accept: 'application/json' }
    });

  if (!response.ok) {
    const err = new Error(`Jira API error ${response.status} for ${issueKey}`);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

async function findConcurrentConflicts(rootNode) {
  if (!rootNode.project) return [];
  const clauses = [];
  if (rootNode.components.length > 0) {
    const compList = rootNode.components.map((c) => `"${c.replace(/"/g, '\\"')}"`).join(', ');
    clauses.push(`component in (${compList})`);
  }
  if (rootNode.fixVersions.length > 0) {
    const verList = rootNode.fixVersions.map((v) => `"${v.replace(/"/g, '\\"')}"`).join(', ');
    clauses.push(`fixVersion in (${verList})`);
  }
  if (clauses.length === 0) return [];

  const jql = `project = "${rootNode.project}" AND statusCategory != Done AND key != "${rootNode.key}" AND (${clauses.join(' OR ')}) ORDER BY updated DESC`;

  try {
    const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        jql,
        maxResults: 5,
        fields: ['summary', 'status', 'assignee', 'components', 'fixVersions']
      })
    });

    if (!response.ok) return [];
    const data = await response.json();
    return (data.issues || []).map((iss) => ({
      key: iss.key,
      summary: iss.fields?.summary || '',
      status: iss.fields?.status?.name || 'Open',
      assignee: iss.fields?.assignee?.displayName || 'Unassigned',
      sharedComponents: (iss.fields?.components || [])
        .map((c) => c.name)
        .filter((c) => rootNode.components.includes(c)),
      sharedFixVersions: (iss.fields?.fixVersions || [])
        .map((v) => v.name)
        .filter((v) => rootNode.fixVersions.includes(v))
    }));
  } catch {
    return [];
  }
}

export async function collectContext(rawIssueKey, { maxDepth = 3, maxNodes = 20 } = {}) {
  const rootKey = assertValidIssueKey(rawIssueKey);
  const visited = new Map();
  const edgeMap = new Map();
  const restrictedKeys = [];
  let truncated = false;

  const rootRaw = await fetchIssueAsUser(rootKey);
  const rootNode = normalizeNode(rootRaw);
  visited.set(rootKey, rootNode);

  let frontier = [rootRaw];
  let depth = 0;

  while (frontier.length > 0 && depth < maxDepth && visited.size < maxNodes) {
    const nextKeys = [];
    for (const rawIssue of frontier) {
      for (const edge of normalizeLinks(rawIssue)) {
        const edgeId = `${edge.from}->${edge.to}:${edge.type}`;
        if (!edgeMap.has(edgeId)) edgeMap.set(edgeId, edge);

        const neighborKey = edge.from === rawIssue.key ? edge.to : edge.from;
        if (!visited.has(neighborKey) && !nextKeys.includes(neighborKey)) {
          nextKeys.push(neighborKey);
        }
      }
    }

    if (nextKeys.length === 0) break;

    const remaining = maxNodes - visited.size;
    if (nextKeys.length > remaining) {
      truncated = true;
    }
    const batch = nextKeys.slice(0, remaining);

    const fetched = [];
    for (let i = 0; i < batch.length; i += 4) {
      const chunk = batch.slice(i, i + 4);
      const settled = await Promise.allSettled(chunk.map((k) => fetchIssueAsUser(k)));
      settled.forEach((res, idx) => {
        const key = chunk[idx];
        if (res.status === 'fulfilled') {
          visited.set(key, normalizeNode(res.value));
          fetched.push(res.value);
        } else {
          restrictedKeys.push(key);
        }
      });
    }

    frontier = fetched;
    depth++;
  }

  for (const rawIssue of frontier) {
    for (const edge of normalizeLinks(rawIssue)) {
      const edgeId = `${edge.from}->${edge.to}:${edge.type}`;
      if (!edgeMap.has(edgeId)) edgeMap.set(edgeId, edge);
    }
  }

  const concurrentConflicts = await findConcurrentConflicts(rootNode);

  return {
    rootKey,
    nodes: [...visited.values()],
    edges: [...edgeMap.values()],
    concurrentConflicts,
    coverage: {
      fetchedCount: visited.size,
      maxNodes,
      maxDepth,
      truncated,
      restrictedKeys
    }
  };
}

export async function assessIssue(issueKey) {
  const snapshot = await collectContext(issueKey, { maxDepth: 3, maxNodes: 20 });
  const risk = calculateRisk(evaluateRules(snapshot));
  const upstream = traverseBlocks(snapshot.rootKey, snapshot.edges, 'upstream', 3);
  const downstream = traverseBlocks(snapshot.rootKey, snapshot.edges, 'downstream', 3);

  return {
    issueKey: snapshot.rootKey,
    rootNode: snapshot.nodes.find((n) => n.key === snapshot.rootKey),
    assessedAt: new Date().toISOString(),
    rulesVersion: '1.0',
    ...risk,
    blastRadius: {
      upstream,
      downstream
    },
    graph: {
      nodes: snapshot.nodes,
      edges: snapshot.edges
    },
    concurrentConflicts: snapshot.concurrentConflicts,
    remediation: rankRemediations(snapshot),
    coverage: snapshot.coverage
  };
}

export async function simulateIssue(issueKey, selectedIssues = []) {
  const snapshot = await collectContext(issueKey, { maxDepth: 3, maxNodes: 20 });
  const validKeys = new Set(snapshot.nodes.map((n) => n.key));
  const filtered = (Array.isArray(selectedIssues) ? selectedIssues : [])
    .map((k) => String(k).trim().toUpperCase())
    .filter((k) => validKeys.has(k) && k !== snapshot.rootKey);

  return simulate(snapshot, filtered);
}

export async function createMitigationTask(parentKey, ruleId) {
  const rootKey = assertValidIssueKey(parentKey);
  const meta = RULE_META[ruleId];
  if (!meta) {
    throw new Error(`Unknown ruleId: ${ruleId}`);
  }

  const rootRaw = await fetchIssueAsUser(rootKey);
  const projectKey = rootRaw.fields?.project?.key;
  if (!projectKey) {
    throw new Error('Could not resolve project key for mitigation task');
  }

  const issueTypesRes = await api
    .asUser()
    .requestJira(route`/rest/api/3/issuetype/project?projectId=${rootRaw.fields.project.id}`, {
      headers: { Accept: 'application/json' }
    });

  let issueTypeName = 'Task';
  if (issueTypesRes.ok) {
    const types = await issueTypesRes.json();
    const taskType = types.find((t) => !t.subtask && t.name.toLowerCase() === 'task') || types.find((t) => !t.subtask);
    if (taskType) issueTypeName = taskType.name;
  }

  const createRes = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      fields: {
        project: { key: projectKey },
        summary: `[ChangeGuard] ${meta.mitigationSummary} for ${rootKey}`,
        issuetype: { name: issueTypeName },
        labels: [meta.mitigationLabel, 'changeguard-mitigation']
      }
    })
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`Failed to create mitigation task (${createRes.status}): ${errText}`);
  }

  const created = await createRes.json();

  await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      type: { name: 'Relates' },
      inwardIssue: { key: created.key },
      outwardIssue: { key: rootKey }
    })
  });

  return { createdKey: created.key, linkedTo: rootKey, label: meta.mitigationLabel };
}
