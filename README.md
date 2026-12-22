# ChangeGuard AI

**Context-aware release impact and counterfactual remediation intelligence for Jira Cloud** — built natively on **Atlassian Forge** (`nodejs26.x`) and **Atlassian Rovo** for **Codegeist 2026**.

> **Other tools tell engineering teams what might go wrong. ChangeGuard AI lets them simulate what to do about it—before shipping.**

---

## The Problem
A Jira issue can look ready for production while hidden organizational risks remain:
- An upstream blocker 2–3 hops away is still unfinished.
- Security review, rollback preparation, incident prevention, or regression validation is missing or incomplete.
- Another open issue in the same project is modifying the same component or `fixVersion`.

Single-ticket checks miss multi-hop dependency chains, while raw LLM chatbots hallucinate subjective risk scores without verifiable evidence.

---

## Key Capabilities
1. **Multi-Hop Dependency & Blast Radius Graph:**
   - Traverses Jira `blocks` / `is blocked by` / `relates to` links up to 3 hops deep (bounded to 20 issues) using cycle-safe breadth-first search (`traverseBlocks`).
   - Maps both **upstream blockers** and **downstream impacted work items**.
2. **Explainable 3-State Risk Engine (`FAIL` / `PASS` / `UNKNOWN`):**
   - Evaluates 6 deterministic, auditable rules:
     - Direct Unresolved Blockers (`30 pts`)
     - Transitive Upstream Blockers (`20 pts`)
     - Security & Compliance Review (`15 pts`)
     - Rollback Readiness (`15 pts`)
     - Historical Incident Prevention (`10 pts`)
     - Release Validation & Testing (`10 pts`)
   - Distinguishes missing evidence (`UNKNOWN`) from confirmed safety (`PASS`), displaying a confirmed-to-upper-bound risk range (e.g. `90–100/100`).
3. **Counterfactual "What-If" Simulator (Zero Jira Writes):**
   - Clones the live Jira graph snapshot in memory (`structuredClone`), applies hypothetical completions, and re-runs the entire rule engine.
   - Ranks individual and grouped remediations by exact marginal risk reduction.
4. **Two-Way Jira Write-Back:**
   - Creates and links missing release-control tasks (`+ Create Mitigation Task`) directly in Jira after human confirmation.
5. **Concurrent Change Conflict Detection:**
   - Queries open issues in the same project sharing `components` or `fixVersions` via `/rest/api/3/search/jql`.
6. **Grounded Atlassian Rovo Agent (`changeguard-agent`):**
   - Shares the exact same `assessIssue` backend service via the `assess-change` action (`actionVerb: GET`) so Rovo never hallucinates scores or issue keys.
   - Includes a built-in **ChangeGuard AI Release Brief** fallback when Rovo Chat sidebar is not enabled on a tenant.

---

## Architecture & Tech Stack
- **Platform:** Atlassian Forge (`nodejs26.x`, `arm64`, zero external servers or databases)
- **Modules (`manifest.yml`):** `jira:issuePanel`, `rovo:agent`, `action`, `function`
- **Frontend:** React Custom UI (`static/hello-world`) + `@forge/bridge`
- **Backend:** `@forge/resolver` + `@forge/api` (`api.asUser()`) + Jira Cloud REST API v3
- **Core Engine (`src/engine.js`):** Pure, zero-dependency JavaScript (unit-tested locally with `node --test`)

---

## Project Structure
```text
changeguard-ai/
├── manifest.yml                 # Forge modules, Rovo agent, action, and scopes
├── package.json
├── src/
│   ├── index.js                 # Forge Resolver + Rovo assessChange action
│   ├── jiraService.js           # Live Jira REST v3 client, BFS collector, JQL conflicts
│   └── engine.js                # Pure deterministic graph, rules, simulator, ranker
├── static/hello-world/          # React Custom UI (3-tab ChangeGuard dashboard)
└── tests/
    └── engine.test.js           # Deterministic unit tests (node --test)
```

---

## Local Development & Testing

```bash
# Run pure engine unit tests (no Atlassian credentials required)
node --test tests/engine.test.js

# Build React Custom UI
cd static/hello-world
npm install --legacy-peer-deps
npm run build
cd ../..

# Lint and deploy
forge lint
forge deploy -e production
forge install --site YOUR-SITE.atlassian.net --product jira --environment production
```
