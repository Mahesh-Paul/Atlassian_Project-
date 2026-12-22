import Resolver from '@forge/resolver';
import { assessIssue, simulateIssue, createMitigationTask } from './jiraService.js';

const resolver = new Resolver();

resolver.define('assessIssue', async ({ context }) => {
  const issueKey = context?.extension?.issue?.key;
  if (!issueKey) {
    throw new Error('Jira issue context unavailable');
  }
  return assessIssue(issueKey);
});

resolver.define('simulateIssue', async ({ payload, context }) => {
  const issueKey = context?.extension?.issue?.key;
  if (!issueKey) {
    throw new Error('Jira issue context unavailable');
  }
  return simulateIssue(issueKey, payload?.selectedIssues || []);
});

resolver.define('createMitigation', async ({ payload, context }) => {
  const issueKey = context?.extension?.issue?.key;
  if (!issueKey) {
    throw new Error('Jira issue context unavailable');
  }
  return createMitigationTask(issueKey, payload?.ruleId);
});

export const handler = resolver.getDefinitions();

export async function assessChange(payload) {
  const rawKey = String(payload?.issueKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(rawKey)) {
    return {
      error: 'A valid Jira issue key (e.g., PAY-204) is required.'
    };
  }

  try {
    return await assessIssue(rawKey);
  } catch (err) {
    return {
      error:
        err.status === 401 || err.status === 403
          ? `Access denied while inspecting ${rawKey}. Ensure you have permission to view this issue.`
          : `Unable to assess ${rawKey}: ${err.message}`
    };
  }
}
