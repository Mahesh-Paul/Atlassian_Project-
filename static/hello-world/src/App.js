import React, { useCallback, useEffect, useState } from 'react';
import { events, invoke, rovo } from '@forge/bridge';
import './styles.css';

const REC_LABELS = {
  HOLD: 'Hold Release',
  REVIEW: 'Review Required',
  READY_FOR_REVIEW: 'Lower Risk · Human Review'
};

function RecommendationBadge({ recommendation }) {
  const cls = `cg-badge cg-badge-${(recommendation || 'REVIEW').toLowerCase()}`;
  return <span className={cls}>{REC_LABELS[recommendation] || recommendation}</span>;
}

export default function App() {
  const [assessment, setAssessment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('evidence');

  const [selectedFixes, setSelectedFixes] = useState([]);
  const [simulation, setSimulation] = useState(null);
  const [simulating, setSimulating] = useState(false);

  const [confirmRule, setConfirmRule] = useState(null);
  const [creatingRule, setCreatingRule] = useState(null);
  const [toast, setToast] = useState('');
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantAnswer, setAssistantAnswer] = useState('');

  const loadAssessment = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await invoke('assessIssue');
      setAssessment(data);
      setSelectedFixes([]);
      setSimulation(null);
    } catch (err) {
      setError(err?.message || 'Failed to load ChangeGuard assessment.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAssessment();
    const subPromise = events.on('JIRA_ISSUE_CHANGED', () => {
      loadAssessment();
    });
    return () => {
      subPromise.then((sub) => sub.unsubscribe());
    };
  }, [loadAssessment]);

  const runSimulation = async (nextFixes) => {
    setSelectedFixes(nextFixes);
    if (nextFixes.length === 0) {
      setSimulation(null);
      return;
    }
    setSimulating(true);
    try {
      const sim = await invoke('simulateIssue', { selectedIssues: nextFixes });
      setSimulation(sim);
    } catch (err) {
      setToast(`Simulation error: ${err?.message || 'Unknown error'}`);
    } finally {
      setSimulating(false);
    }
  };

  const toggleIssueFix = (issueKeys) => {
    const set = new Set(selectedFixes);
    const allSelected = issueKeys.every((k) => set.has(k));
    if (allSelected) {
      issueKeys.forEach((k) => set.delete(k));
    } else {
      issueKeys.forEach((k) => set.add(k));
    }
    runSimulation([...set]);
  };

  const simulateAll = () => {
    if (!assessment?.remediation) return;
    const allKeys = [...new Set(assessment.remediation.flatMap((r) => r.issueKeys))];
    runSimulation(allKeys);
  };

  const handleCreateMitigation = async (ruleId) => {
    setCreatingRule(ruleId);
    setToast('');
    try {
      const res = await invoke('createMitigation', { ruleId });
      setConfirmRule(null);
      setToast(`Created & linked ${res.createdKey} (${res.label}). Refreshing...`);
      await loadAssessment();
    } catch (err) {
      setToast(`Could not create task: ${err?.message || 'Permission or API error'}`);
    } finally {
      setCreatingRule(null);
    }
  };

  const buildLocalBrief = (questionType = 'summary') => {
    if (!assessment) return '';
    const failing = assessment.findings.filter((f) => f.state === 'FAIL');
    const unknown = assessment.findings.filter((f) => f.state === 'UNKNOWN');
    const topFix = assessment.remediation?.[0];
    const upCount = assessment.blastRadius?.upstream?.length || 0;
    const downCount = assessment.blastRadius?.downstream?.length || 0;
    const conflicts = assessment.concurrentConflicts?.length || 0;

    if (questionType === 'fix') {
      if (!topFix) {
        return `No failing blockers or controls found on ${assessment.issueKey}. Resolve the ${unknown.length} UNKNOWN control(s) to complete verification.`;
      }
      return `Recommended first action: ${topFix.label} (reduces risk by −${topFix.scoreReduction} pts to ${topFix.simulatedRisk}/100).`;
    }
    if (questionType === 'blast') {
      return `${assessment.issueKey} has ${upCount} upstream blocker(s), ${downCount} downstream impacted work item(s), and ${conflicts} concurrent component/version conflict(s).`;
    }
    return [
      `Decision for ${assessment.issueKey}: ${REC_LABELS[assessment.recommendation] || assessment.recommendation} (Risk: ${assessment.complete ? assessment.score : `${assessment.score}–${assessment.upperBound}`}/100).`,
      failing.length
        ? `Confirmed risks (${failing.length}): ${failing.map((f) => f.title).join(', ')}.`
        : 'No confirmed failing rules.',
      unknown.length
        ? `Missing evidence (${unknown.length}): ${unknown.map((f) => f.title).join(', ')}.`
        : 'All 6 release controls have verified evidence.',
      topFix ? `Top remediation: ${topFix.label} (−${topFix.scoreReduction} pts).` : ''
    ]
      .filter(Boolean)
      .join(' ');
  };

  const openRovo = async () => {
    if (!assessment) return;
    setAssistantAnswer(buildLocalBrief('summary'));
    setAssistantOpen((prev) => !prev);
    try {
      const enabled = typeof rovo?.isEnabled === 'function' ? await rovo.isEnabled() : false;
      if (enabled) {
        await rovo.open({
          type: 'forge',
          agentName: 'ChangeGuard AI',
          agentKey: 'changeguard-agent',
          prompt: `Assess ${assessment.issueKey}. Explain the top risks, multi-hop blockers, blast radius, and recommended remediation order. Distinguish confirmed findings from unknown evidence.`
        });
      }
    } catch {
      // Built-in assistant drawer is already open above
    }
  };

  if (loading && !assessment) {
    return <div className="cg-root">Analyzing Jira dependency graph and release readiness...</div>;
  }

  if (error) {
    return (
      <div className="cg-root">
        <div className="cg-error">
          <strong>ChangeGuard AI could not complete the assessment</strong>
          <div>{error}</div>
          <button className="cg-btn" style={{ marginTop: 8 }} onClick={loadAssessment}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const nodeMap = new Map((assessment.graph?.nodes || []).map((n) => [n.key, n]));
  const scoreDisplay = assessment.complete
    ? `${assessment.score}/100`
    : `${assessment.score}–${assessment.upperBound}/100`;

  return (
    <div className="cg-root">
      <div className="cg-header">
        <div>
          <div className="cg-title-row">
            <span className="cg-brand">ChangeGuard AI</span>
            <span className="cg-issue-pill">{assessment.issueKey}</span>
            <RecommendationBadge recommendation={assessment.recommendation} />
          </div>
          <div className="cg-subtitle">
            {assessment.rootNode?.summary || 'Release readiness intelligence'}
          </div>
        </div>
        <div className="cg-actions">
          <button className="cg-btn" onClick={loadAssessment} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
          <button className="cg-btn cg-btn-primary" onClick={openRovo}>
            Ask ChangeGuard AI
          </button>
        </div>
      </div>

      {toast && <div className="cg-alert">{toast}</div>}

      {assistantOpen && (
        <div className="cg-card" style={{ borderColor: '#0052cc', background: '#f4f8ff' }}>
          <div className="cg-card-head" style={{ marginBottom: 6 }}>
            <div className="cg-card-title">ChangeGuard AI Release Brief</div>
            <button className="cg-btn" onClick={() => setAssistantOpen(false)}>Close</button>
          </div>
          <div style={{ fontSize: 12.5, marginBottom: 8 }}>{assistantAnswer}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="cg-btn" onClick={() => setAssistantAnswer(buildLocalBrief('summary'))}>
              Readiness Summary
            </button>
            <button className="cg-btn" onClick={() => setAssistantAnswer(buildLocalBrief('fix'))}>
              What to Fix First?
            </button>
            <button className="cg-btn" onClick={() => setAssistantAnswer(buildLocalBrief('blast'))}>
              Blast Radius?
            </button>
          </div>
          <div style={{ fontSize: 11, color: '#5e6c84', marginTop: 6 }}>
            Note: Native Rovo Chat sidebar is not enabled on this Jira site; showing ChangeGuard's built-in evidence assistant.
          </div>
        </div>
      )}

      {assessment.coverage?.truncated && (
        <div className="cg-alert">
          Graph traversal reached the MVP limit ({assessment.coverage.maxNodes} issues / {assessment.coverage.maxDepth} hops).
          Uninspected branches are reflected in the upper-bound risk score.
        </div>
      )}

      <div className="cg-kpi-grid">
        <div className="cg-kpi">
          <div className="cg-kpi-label">Readiness Risk</div>
          <div className="cg-kpi-value">{scoreDisplay}</div>
        </div>
        <div className="cg-kpi">
          <div className="cg-kpi-label">Upstream Blockers</div>
          <div className="cg-kpi-value">{assessment.blastRadius?.upstream?.length || 0}</div>
        </div>
        <div className="cg-kpi">
          <div className="cg-kpi-label">Downstream Impact</div>
          <div className="cg-kpi-value">{assessment.blastRadius?.downstream?.length || 0}</div>
        </div>
        <div className="cg-kpi">
          <div className="cg-kpi-label">Concurrent Conflicts</div>
          <div className="cg-kpi-value">{assessment.concurrentConflicts?.length || 0}</div>
        </div>
      </div>

      <div className="cg-tabs">
        <button className={`cg-tab ${tab === 'evidence' ? 'active' : ''}`} onClick={() => setTab('evidence')}>
          Evidence & Controls ({assessment.findings.length})
        </button>
        <button className={`cg-tab ${tab === 'simulator' ? 'active' : ''}`} onClick={() => setTab('simulator')}>
          What-If Simulator ({assessment.remediation?.length || 0})
        </button>
        <button className={`cg-tab ${tab === 'graph' ? 'active' : ''}`} onClick={() => setTab('graph')}>
          Blast Radius & Conflicts
        </button>
      </div>

      {tab === 'evidence' && (
        <div>
          {assessment.findings.map((f) => (
            <div className="cg-card" key={f.ruleId}>
              <div className="cg-card-head">
                <div className="cg-card-title">
                  {f.title} <span style={{ color: '#5e6c84', fontWeight: 400 }}>(+{f.weight} pts)</span>
                </div>
                <span className={`cg-badge cg-badge-${f.state.toLowerCase()}`}>{f.state}</span>
              </div>

              {f.evidence.map((ev, idx) => (
                <div key={idx} className={`cg-evidence-item ${f.state.toLowerCase()}`}>
                  <div>
                    {ev.issueKey && <strong>{ev.issueKey} · </strong>}
                    {ev.reason}
                  </div>
                  {ev.path && ev.path.length > 1 && (
                    <div className="cg-path">Path: {ev.path.join(' → ')}</div>
                  )}
                </div>
              ))}

              {f.state === 'UNKNOWN' && (
                <div style={{ marginTop: 8 }}>
                  {confirmRule === f.ruleId ? (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span style={{ fontSize: 12 }}>Create & link a Jira mitigation task?</span>
                      <button
                        className="cg-btn cg-btn-primary"
                        onClick={() => handleCreateMitigation(f.ruleId)}
                        disabled={creatingRule === f.ruleId}
                      >
                        {creatingRule === f.ruleId ? 'Creating...' : 'Confirm'}
                      </button>
                      <button className="cg-btn" onClick={() => setConfirmRule(null)}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button className="cg-btn" onClick={() => setConfirmRule(f.ruleId)}>
                      + Create Mitigation Task
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === 'simulator' && (
        <div>
          <div className="cg-sim-banner">
            <div>
              <div className="cg-kpi-label">Actual Risk</div>
              <div className="cg-kpi-value">{assessment.score}/100</div>
              <RecommendationBadge recommendation={assessment.recommendation} />
            </div>
            <div>
              <div className="cg-kpi-label">Simulated Risk</div>
              <div className="cg-kpi-value">
                {simulating ? '...' : `${simulation ? simulation.simulatedRisk : assessment.score}/100`}
              </div>
              <RecommendationBadge
                recommendation={simulation ? simulation.simulatedRecommendation : assessment.recommendation}
              />
            </div>
            <div>
              <div className="cg-kpi-label">Risk Reduction</div>
              <div className="cg-kpi-value" style={{ color: '#216e4e' }}>
                {simulation ? `−${simulation.scoreReduction} pts` : '0 pts'}
              </div>
              <div style={{ fontSize: 11, color: '#5e6c84' }}>Hypothetical · No Jira writes</div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <button
              className="cg-btn cg-btn-primary"
              onClick={simulateAll}
              disabled={!assessment.remediation?.length || simulating}
            >
              Simulate All Fixes
            </button>
            <button
              className="cg-btn"
              onClick={() => runSimulation([])}
              disabled={selectedFixes.length === 0 || simulating}
            >
              Reset Simulation
            </button>
          </div>

          {(!assessment.remediation || assessment.remediation.length === 0) && (
            <div className="cg-card">No open failing remediation items to simulate.</div>
          )}

          {(assessment.remediation || []).map((item) => {
            const checked = item.issueKeys.every((k) => selectedFixes.includes(k));
            return (
              <label key={item.id} className="cg-sim-row">
                <span className="cg-sim-left">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleIssueFix(item.issueKeys)}
                  />
                  <span>
                    <strong>{item.label}</strong>
                    <div style={{ fontSize: 11, color: '#5e6c84' }}>
                      Status: {item.status} {item.isGroup ? `(${item.issueKeys.join(', ')})` : ''}
                    </div>
                  </span>
                </span>
                <span className="cg-delta">
                  {item.scoreReduction > 0 ? `−${item.scoreReduction} pts` : 'Grouped'}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {tab === 'graph' && (
        <div>
          <div className="cg-graph-grid" style={{ marginBottom: 12 }}>
            <div className="cg-graph-col">
              <h4>Upstream Blockers ({assessment.blastRadius?.upstream?.length || 0})</h4>
              {(assessment.blastRadius?.upstream || []).length === 0 && (
                <div style={{ color: '#5e6c84', fontSize: 12 }}>None</div>
              )}
              {(assessment.blastRadius?.upstream || []).map((u) => {
                const n = nodeMap.get(u.key);
                return (
                  <div className="cg-node-chip" key={u.key}>
                    <strong>{u.key}</strong> · {u.depth}-hop
                    <div style={{ fontSize: 11, color: '#5e6c84' }}>
                      {n?.summary || 'Linked issue'} ({n?.status || 'Unknown'})
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="cg-graph-col">
              <h4>Target Change</h4>
              <div className="cg-node-chip" style={{ borderColor: '#0052cc', background: '#e9f2ff' }}>
                <strong>{assessment.issueKey}</strong>
                <div style={{ fontSize: 11 }}>{assessment.rootNode?.summary}</div>
                <div style={{ fontSize: 11, color: '#5e6c84', marginTop: 2 }}>
                  Status: {assessment.rootNode?.status}
                </div>
              </div>
            </div>

            <div className="cg-graph-col">
              <h4>Downstream Impact ({assessment.blastRadius?.downstream?.length || 0})</h4>
              {(assessment.blastRadius?.downstream || []).length === 0 && (
                <div style={{ color: '#5e6c84', fontSize: 12 }}>None</div>
              )}
              {(assessment.blastRadius?.downstream || []).map((d) => {
                const n = nodeMap.get(d.key);
                return (
                  <div className="cg-node-chip" key={d.key}>
                    <strong>{d.key}</strong> · {d.depth}-hop
                    <div style={{ fontSize: 11, color: '#5e6c84' }}>
                      {n?.summary || 'Downstream work'} ({n?.status || 'Unknown'})
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="cg-card">
            <div className="cg-card-title" style={{ marginBottom: 6 }}>
              Concurrent Change Conflicts ({assessment.concurrentConflicts?.length || 0})
            </div>
            {(assessment.concurrentConflicts || []).length === 0 ? (
              <div style={{ color: '#5e6c84', fontSize: 12 }}>
                No other open issues in {assessment.rootNode?.project} share the same components or fixVersions.
              </div>
            ) : (
              assessment.concurrentConflicts.map((c) => (
                <div key={c.key} className="cg-evidence-item unknown">
                  <strong>{c.key}</strong>: {c.summary} ({c.status} · {c.assignee})
                  <div style={{ fontSize: 11, color: '#5e6c84' }}>
                    Shared: {[...c.sharedComponents, ...c.sharedFixVersions].join(', ')}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
