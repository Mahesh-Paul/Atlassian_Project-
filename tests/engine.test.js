import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLinks,
  traverseBlocks,
  evaluateRules,
  calculateRisk,
  simulate,
  rankRemediations
} from '../src/engine.js';

function makeSnapshot() {
  return {
    rootKey: 'PAY-204',
    coverage: { truncated: false, restrictedKeys: [] },
    nodes: [
      { key: 'PAY-204', summary: 'Release Payments API v2.4', status: 'In Progress', statusCategory: 'indeterminate', labels: ['release'], issueType: 'Task' },
      { key: 'AUTH-142', summary: 'Auth API dependency', status: 'In Progress', statusCategory: 'indeterminate', labels: [], issueType: 'Task' },
      { key: 'AUTH-135', summary: 'Implement token validation', status: 'To Do', statusCategory: 'new', labels: [], issueType: 'Task' },
      { key: 'SEC-101', summary: 'Update API access policy', status: 'To Do', statusCategory: 'new', labels: [], issueType: 'Task' },
      { key: 'PAY-210', summary: 'Security review', status: 'To Do', statusCategory: 'new', labels: ['cg-security-review'], issueType: 'Task' },
      { key: 'PAY-211', summary: 'Rollback plan', status: 'To Do', statusCategory: 'new', labels: ['cg-rollback-plan'], issueType: 'Task' },
      { key: 'INC-089', summary: 'Previous outage preventive action', status: 'To Do', statusCategory: 'new', labels: ['cg-incident-prevention'], issueType: 'Task' },
      { key: 'TEST-107', summary: 'Regression validation', status: 'Done', statusCategory: 'done', labels: ['cg-test-validation'], issueType: 'Task' },
      { key: 'BILL-143', summary: 'Update billing integration', status: 'To Do', statusCategory: 'new', labels: [], issueType: 'Task' }
    ],
    edges: [
      { from: 'AUTH-135', to: 'AUTH-142', type: 'BLOCKS' },
      { from: 'SEC-101', to: 'AUTH-142', type: 'BLOCKS' },
      { from: 'AUTH-142', to: 'PAY-204', type: 'BLOCKS' },
      { from: 'PAY-204', to: 'BILL-143', type: 'BLOCKS' }
    ]
  };
}

test('normalizeLinks handles inward and outward blocking directions without duplicates', () => {
  const issue = {
    key: 'PAY-204',
    fields: {
      issuelinks: [
        { id: '1', type: { inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'AUTH-142' } },
        { id: '2', type: { inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'AUTH-142' } },
        { id: '3', type: { inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'BILL-143' } }
      ]
    }
  };
  const edges = normalizeLinks(issue);
  assert.equal(edges.length, 2);
  assert.deepEqual(edges[0], { from: 'AUTH-142', to: 'PAY-204', type: 'BLOCKS', label: 'is blocked by', linkId: '1' });
  assert.deepEqual(edges[1], { from: 'PAY-204', to: 'BILL-143', type: 'BLOCKS', label: 'blocks', linkId: '3' });
});

test('traverseBlocks terminates on cycles and tracks depth & shortest path', () => {
  const edges = [
    { from: 'A-1', to: 'B-1', type: 'BLOCKS' },
    { from: 'B-1', to: 'A-1', type: 'BLOCKS' },
    { from: 'B-1', to: 'C-1', type: 'BLOCKS' }
  ];
  const downstream = traverseBlocks('A-1', edges, 'downstream', 3);
  assert.equal(downstream.length, 2);
  assert.deepEqual(downstream.map((d) => d.key), ['B-1', 'C-1']);
});

test('high-risk scenario scores 90/100 and recommends HOLD', () => {
  const snap = makeSnapshot();
  const risk = calculateRisk(evaluateRules(snap));
  assert.equal(risk.score, 90);
  assert.equal(risk.upperBound, 90);
  assert.equal(risk.complete, true);
  assert.equal(risk.recommendation, 'HOLD');
});

test('missing control issues produce UNKNOWN state with accurate upperBound', () => {
  const snap = {
    rootKey: 'PAY-1',
    coverage: { truncated: false },
    nodes: [{ key: 'PAY-1', summary: 'Simple task', status: 'To Do', statusCategory: 'new', labels: [], issueType: 'Task' }],
    edges: []
  };
  const risk = calculateRisk(evaluateRules(snap));
  assert.equal(risk.score, 0);
  assert.equal(risk.upperBound, 50);
  assert.equal(risk.complete, false);
  assert.equal(risk.recommendation, 'REVIEW');
});

test('resolving one of two transitive blockers does not clear capped category', () => {
  const snap = makeSnapshot();
  const sim = simulate(snap, ['AUTH-135']);
  assert.equal(sim.actualRisk, 90);
  assert.equal(sim.simulatedRisk, 90);
  assert.equal(sim.scoreReduction, 0);
});

test('resolving both transitive blockers and direct blocker drops score by 50', () => {
  const snap = makeSnapshot();
  const sim = simulate(snap, ['AUTH-142', 'AUTH-135', 'SEC-101']);
  assert.equal(sim.simulatedRisk, 40);
  assert.equal(sim.scoreReduction, 50);
  assert.equal(sim.simulatedRecommendation, 'REVIEW');
  // Original snapshot must remain untouched
  assert.equal(snap.nodes.find((n) => n.key === 'AUTH-142').statusCategory, 'indeterminate');
});

test('rankRemediations prioritizes highest impact fixes and includes blocker groups', () => {
  const snap = makeSnapshot();
  const ranked = rankRemediations(snap);
  assert.equal(ranked[0].id, 'AUTH-142');
  assert.equal(ranked[0].scoreReduction, 30);
  const group = ranked.find((r) => r.isGroup);
  assert.ok(group);
  assert.equal(group.scoreReduction, 20);
});
