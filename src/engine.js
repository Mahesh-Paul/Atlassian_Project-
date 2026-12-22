export const RULE_WEIGHTS = {
  DIRECT_BLOCKER: 30,
  TRANSITIVE_BLOCKER: 20,
  SECURITY_REVIEW: 15,
  ROLLBACK_PLAN: 15,
  INCIDENT_PREVENTION: 10,
  TEST_VALIDATION: 10
};

export const RULE_META = {
  DIRECT_BLOCKER: {
    title: 'Direct Unresolved Blockers',
    actionLabel: 'Resolve direct blocking issue(s)',
    mitigationSummary: 'Resolve direct release blocker',
    mitigationLabel: 'cg-blocker-resolution'
  },
  TRANSITIVE_BLOCKER: {
    title: 'Transitive Upstream Blockers',
    actionLabel: 'Clear multi-hop upstream dependencies',
    mitigationSummary: 'Resolve transitive upstream dependency',
    mitigationLabel: 'cg-blocker-resolution'
  },
  SECURITY_REVIEW: {
    title: 'Security & Compliance Review',
    actionLabel: 'Complete security approval task',
    mitigationSummary: 'Complete security review before release',
    mitigationLabel: 'cg-security-review'
  },
  ROLLBACK_PLAN: {
    title: 'Rollback Readiness',
    actionLabel: 'Document and verify rollback plan',
    mitigationSummary: 'Prepare and verify release rollback plan',
    mitigationLabel: 'cg-rollback-plan'
  },
  INCIDENT_PREVENTION: {
    title: 'Historical Incident Prevention',
    actionLabel: 'Verify preventive actions from past incidents',
    mitigationSummary: 'Verify incident prevention checklist',
    mitigationLabel: 'cg-incident-prevention'
  },
  TEST_VALIDATION: {
    title: 'Release Validation & Testing',
    actionLabel: 'Complete release regression validation',
    mitigationSummary: 'Complete release validation and QA sign-off',
    mitigationLabel: 'cg-test-validation'
  }
};

const CONTROL_MATCHERS = {
  SECURITY_REVIEW: {
    label: 'cg-security-review',
    keywords: ['security', 'secops', 'compliance', 'auth policy', 'penetration', 'vulnerability']
  },
  ROLLBACK_PLAN: {
    label: 'cg-rollback-plan',
    keywords: ['rollback', 'revert', 'backout', 'recovery plan', 'failback']
  },
  INCIDENT_PREVENTION: {
    label: 'cg-incident-prevention',
    keywords: ['incident', 'outage', 'postmortem', 'preventive', 'rca', 'sev-']
  },
  TEST_VALIDATION: {
    label: 'cg-test-validation',
    keywords: ['regression', 'qa sign', 'test plan', 'test validation', 'smoke test', 'e2e test']
  }
};

export function normalizeNode(issue) {
  const fields = issue?.fields || {};
  return {
    key: issue.key,
    summary: fields.summary || '',
    status: fields.status?.name || 'Unknown',
    statusCategory: (fields.status?.statusCategory?.key || 'indeterminate').toLowerCase(),
    priority: fields.priority?.name || 'Medium',
    assignee: fields.assignee?.displayName || 'Unassigned',
    project: fields.project?.key || '',
    issueType: fields.issuetype?.name || 'Task',
    labels: (fields.labels || []).map((l) => String(l).toLowerCase()),
    components: (fields.components || []).map((c) => c.name).filter(Boolean),
    fixVersions: (fields.fixVersions || []).map((v) => v.name).filter(Boolean),
    updated: fields.updated || null
  };
}

/**
 * Normalize Jira issue links into directed graph edges.
 * Convention: from -> to with type "BLOCKS" means `from` blocks `to`.
 */
export function normalizeLinks(issue) {
  const edges = [];
  const seen = new Set();

  for (const link of issue?.fields?.issuelinks || []) {
    const other = link.inwardIssue || link.outwardIssue;
    if (!other?.key) continue;

    const isInward = Boolean(link.inwardIssue);
    const label = (isInward ? link.type?.inward : link.type?.outward || '').toLowerCase().trim();

    let edge = null;
    if (label === 'blocks') {
      edge = { from: issue.key, to: other.key, type: 'BLOCKS', label, linkId: link.id || '' };
    } else if (label === 'is blocked by') {
      edge = { from: other.key, to: issue.key, type: 'BLOCKS', label, linkId: link.id || '' };
    } else {
      edge = {
        from: isInward ? other.key : issue.key,
        to: isInward ? issue.key : other.key,
        type: 'RELATES',
        label: label || 'relates to',
        linkId: link.id || ''
      };
    }

    const dedupKey = `${edge.from}->${edge.to}:${edge.type}`;
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey);
      edges.push(edge);
    }
  }
  return edges;
}

/**
 * Bounded cycle-safe BFS over BLOCKS edges.
 * direction: "upstream" (who blocks root) | "downstream" (who root blocks)
 */
export function traverseBlocks(root, edges, direction = 'downstream', maxDepth = 3) {
  const queue = [{ key: root, depth: 0, path: [root] }];
  const visited = new Set([root]);
  const result = [];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current.depth >= maxDepth) continue;

    for (const edge of edges) {
      if (edge.type !== 'BLOCKS') continue;
      const matches = direction === 'upstream' ? edge.to === current.key : edge.from === current.key;
      if (!matches) continue;

      const nextKey = direction === 'upstream' ? edge.from : edge.to;
      if (visited.has(nextKey)) continue;

      visited.add(nextKey);
      const nextNode = {
        key: nextKey,
        depth: current.depth + 1,
        path: [...current.path, nextKey]
      };
      result.push(nextNode);
      queue.push(nextNode);
    }
  }

  return result;
}

function isUnresolved(node) {
  return node && node.statusCategory !== 'done';
}

function matchesControlRule(node, ruleId) {
  const matcher = CONTROL_MATCHERS[ruleId];
  if (!matcher) return false;
  if (node.labels?.includes(matcher.label)) return true;
  const text = `${node.summary} ${node.issueType}`.toLowerCase();
  return matcher.keywords.some((kw) => text.includes(kw));
}

export function evaluateRules(snapshot) {
  const { rootKey, nodes = [], edges = [], coverage = {} } = snapshot;
  const nodeMap = new Map(nodes.map((n) => [n.key, n]));

  const upstream = traverseBlocks(rootKey, edges, 'upstream', 3);
  const directUpstream = upstream.filter((u) => u.depth === 1);
  const transitiveUpstream = upstream.filter((u) => u.depth >= 2);

  const checks = {};

  // 1. Direct unresolved blockers
  const unresolvedDirect = directUpstream.filter((u) => isUnresolved(nodeMap.get(u.key)));
  if (unresolvedDirect.length > 0) {
    checks.DIRECT_BLOCKER = {
      state: 'FAIL',
      evidence: unresolvedDirect.map((u) => {
        const n = nodeMap.get(u.key);
        return {
          issueKey: u.key,
          summary: n?.summary || u.key,
          status: n?.status || 'Unknown',
          path: [...u.path].reverse(),
          relationship: 'Direct upstream blocker',
          reason: `${u.key} (${n?.status || 'Open'}) directly blocks ${rootKey}`,
          recommendedAction: `Resolve ${u.key}`
        };
      })
    };
  } else if (coverage.truncated) {
    checks.DIRECT_BLOCKER = {
      state: 'UNKNOWN',
      evidence: [{ reason: 'Dependency graph was truncated before all direct links were inspected.' }]
    };
  } else {
    checks.DIRECT_BLOCKER = {
      state: 'PASS',
      evidence: directUpstream.length
        ? [{ reason: `All ${directUpstream.length} direct blocker(s) are resolved.` }]
        : [{ reason: 'No direct blocking dependencies found.' }]
    };
  }

  // 2. Transitive unresolved blockers (depth >= 2)
  const unresolvedTransitive = transitiveUpstream.filter((u) => isUnresolved(nodeMap.get(u.key)));
  if (unresolvedTransitive.length > 0) {
    checks.TRANSITIVE_BLOCKER = {
      state: 'FAIL',
      evidence: unresolvedTransitive.map((u) => {
        const n = nodeMap.get(u.key);
        return {
          issueKey: u.key,
          summary: n?.summary || u.key,
          status: n?.status || 'Unknown',
          path: [...u.path].reverse(),
          relationship: `${u.depth}-hop upstream blocker`,
          reason: `${u.key} (${n?.status || 'Open'}) blocks upstream path to ${rootKey}`,
          recommendedAction: `Resolve ${u.key}`
        };
      })
    };
  } else if (coverage.truncated) {
    checks.TRANSITIVE_BLOCKER = {
      state: 'UNKNOWN',
      evidence: [{ reason: 'Multi-hop dependency traversal reached fetch limit.' }]
    };
  } else {
    checks.TRANSITIVE_BLOCKER = {
      state: 'PASS',
      evidence: transitiveUpstream.length
        ? [{ reason: `All ${transitiveUpstream.length} transitive blocker(s) are resolved.` }]
        : [{ reason: 'No unresolved multi-hop blockers detected.' }]
    };
  }

  // 3–6. Release control rules (Security, Rollback, Incident Prevention, Test Validation)
  const connectedNodes = nodes.filter((n) => n.key !== rootKey);
  for (const ruleId of ['SECURITY_REVIEW', 'ROLLBACK_PLAN', 'INCIDENT_PREVENTION', 'TEST_VALIDATION']) {
    const labelName = CONTROL_MATCHERS[ruleId].label;
    const explicitLabeled = connectedNodes.filter((n) => n.labels?.includes(labelName));
    const matched = explicitLabeled.length > 0 ? explicitLabeled : connectedNodes.filter((n) => matchesControlRule(n, ruleId));
    if (matched.length === 0) {
      checks[ruleId] = {
        state: 'UNKNOWN',
        evidence: [
          {
            reason: `No linked issue found with label "${CONTROL_MATCHERS[ruleId].label}" or matching keywords.`,
            recommendedAction: RULE_META[ruleId].actionLabel
          }
        ]
      };
    } else {
      const openMatched = matched.filter(isUnresolved);
      if (openMatched.length > 0) {
        checks[ruleId] = {
          state: 'FAIL',
          evidence: openMatched.map((n) => ({
            issueKey: n.key,
            summary: n.summary,
            status: n.status,
            relationship: 'Linked release control',
            reason: `${n.key} (${n.status}) is not yet completed`,
            recommendedAction: `Complete ${n.key}`
          }))
        };
      } else {
        checks[ruleId] = {
          state: 'PASS',
          evidence: matched.map((n) => ({
            issueKey: n.key,
            summary: n.summary,
            status: n.status,
            relationship: 'Linked release control',
            reason: `${n.key} is ${n.status}`
          }))
        };
      }
    }
  }

  return checks;
}

export function calculateRisk(checks) {
  let lower = 0;
  let upper = 0;
  let unknownCount = 0;
  const findings = [];

  for (const [ruleId, weight] of Object.entries(RULE_WEIGHTS)) {
    const check = checks[ruleId] || { state: 'UNKNOWN', evidence: [] };
    if (check.state === 'FAIL') {
      lower += weight;
      upper += weight;
    } else if (check.state === 'UNKNOWN') {
      upper += weight;
      unknownCount++;
    }

    findings.push({
      ruleId,
      title: RULE_META[ruleId].title,
      state: check.state,
      weight,
      evidence: check.evidence || []
    });
  }

  let recommendation = 'READY_FOR_REVIEW';
  if (lower >= 60) {
    recommendation = 'HOLD';
  } else if (unknownCount > 0 || upper >= 30) {
    recommendation = 'REVIEW';
  }

  return {
    score: lower,
    upperBound: upper,
    complete: unknownCount === 0,
    unknownCount,
    recommendation,
    findings
  };
}

/**
 * Counterfactual What-If Simulator: clones the snapshot, marks selected issues as Done,
 * and re-evaluates the entire graph & rule engine without touching Jira.
 */
export function simulate(snapshot, issueKeys = []) {
  const cloned = structuredClone(snapshot);
  const selected = new Set(issueKeys);

  for (const node of cloned.nodes) {
    if (selected.has(node.key)) {
      node.statusCategory = 'done';
      node.status = 'Done (Simulated)';
    }
  }

  const before = calculateRisk(evaluateRules(snapshot));
  const after = calculateRisk(evaluateRules(cloned));

  return {
    hypothetical: true,
    selectedIssues: [...selected],
    actualRisk: before.score,
    simulatedRisk: after.score,
    scoreReduction: before.score - after.score,
    actualUpperBound: before.upperBound,
    simulatedUpperBound: after.upperBound,
    actualRecommendation: before.recommendation,
    simulatedRecommendation: after.recommendation,
    remainingFindings: after.findings.filter((f) => f.state !== 'PASS')
  };
}

/**
 * Ranks individual & grouped candidate fixes by exact counterfactual risk reduction.
 */
export function rankRemediations(snapshot) {
  const baseline = calculateRisk(evaluateRules(snapshot));
  const nodeMap = new Map((snapshot.nodes || []).map((n) => [n.key, n]));

  const candidateKeys = new Set();
  const groupCandidates = [];

  for (const finding of baseline.findings) {
    if (finding.state !== 'FAIL') continue;
    const keys = finding.evidence.map((e) => e.issueKey).filter(Boolean);
    keys.forEach((k) => candidateKeys.add(k));
    if (keys.length > 1) {
      groupCandidates.push({
        id: `group:${finding.ruleId}`,
        label: `Resolve all ${finding.title.toLowerCase()}`,
        issueKeys: [...new Set(keys)],
        ruleId: finding.ruleId
      });
    }
  }

  const candidates = [];
  for (const key of candidateKeys) {
    const node = nodeMap.get(key);
    const sim = simulate(snapshot, [key]);
    candidates.push({
      id: key,
      label: node?.summary ? `${key}: ${node.summary}` : key,
      issueKeys: [key],
      status: node?.status || 'Open',
      scoreReduction: sim.scoreReduction,
      simulatedRisk: sim.simulatedRisk,
      isGroup: false
    });
  }

  for (const grp of groupCandidates) {
    const sim = simulate(snapshot, grp.issueKeys);
    if (sim.scoreReduction > 0) {
      candidates.push({
        id: grp.id,
        label: grp.label,
        issueKeys: grp.issueKeys,
        status: `${grp.issueKeys.length} issues`,
        scoreReduction: sim.scoreReduction,
        simulatedRisk: sim.simulatedRisk,
        isGroup: true
      });
    }
  }

  candidates.sort((a, b) => b.scoreReduction - a.scoreReduction || a.issueKeys.length - b.issueKeys.length);
  return candidates;
}
