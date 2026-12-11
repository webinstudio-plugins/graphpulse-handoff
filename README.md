# GraphPulse Handoff

**What will stall if this engineer steps away today, and who can cover it?** GraphPulse traces open Jira work, blocking dependencies and Confluence knowledge to answer both questions inside Jira.

| Surface | What to do |
| --- | --- |
| **GraphPulse Continuity Map** · Jira project page | Choose an owner, inspect the blast radius, compare backups and record the handoff. Zoom, drag or use the searchable work list. |
| **GraphPulse Context** · Jira issue panel | Check ownership concentration, blockers and runbooks. Assign a handoff watch to the suggested reviewer. |
| **GraphPulse Continuity Advisor** · Rovo | Ask for project risk, simulate an absence, locate knowledge silos or explicitly request a Jira handoff comment. |

## Architecture

```mermaid
flowchart LR
  P[Jira project map] --> B[Forge Bridge]
  I[Jira issue panel] --> B
  B --> R[Forge resolver]
  A[Rovo agent] --> F[Four actions]
  R --> S[Continuity service]
  F --> S
  S --> G[Permission-scoped graph]
  G -->|asUser| T[Teamwork Graph GraphQL]
  G -->|asUser| J[Jira REST v3]
  G -->|asUser| C[Confluence CQL]
  G --> E[Scoring and absence simulation]
  E --> S
  S --> K[Forge KVS]
  F -->|Explicit publish only| W[Jira comment and audit]
```

Forge runs the backend on Node.js 24 ARM64. Both Custom UI bundles include their scripts, CSS and icon. The app declares no external permissions, remotes, paid API client or external backend. Jira is required. Confluence is optional. The release owner can confirm [Runs on Atlassian eligibility](https://developer.atlassian.com/platform/forge/runs-on-atlassian-apps/) after registration.

## From graph to decision

1. Read up to **40 visible issues** by priority and recent updates. An issue panel always includes its own item. Completed work does not affect the score. The UI flags a limited scan.
2. Run [curated Teamwork Graph queries](https://developer.atlassian.com/platform/teamwork-graph/curated-queries/) as the current user. Named operations check assignments, recent updates, blocking direction, related work and page contributors. No persisted-query setup is needed.
3. Merge Jira links with same-site remote page IDs and exact issue-key mentions verified against CQL results. Keep distinct evidence sources on each edge. Do not persist page bodies.
4. Simulate locally. Every directly owned issue becomes orphaned. Follow outgoing blocking links transitively, counting each affected issue once. Exclude the absent person from downstream backup choices.

Open the **Teamwork Graph** badge for the merged counts, graph-only counts, request ID if returned, failed fields and coverage limits. **Graph only** isolates matched graph links. The evidence list includes contributors without assigned work. A successful schema probe alone appears as **Probe only**. If a preview field fails, usable graph results and accessible REST records still contribute. Incomplete lookups remain **Unchecked**.

Each graph connection reads up to 25 results. Page discovery checks up to eight same-site Jira links per issue and twelve CQL hits per eight-issue group, retaining up to 32 distinct pages. The read budget is 16.5 seconds. An absence plan covers only the caller's visible sample.

### Score and ranking

**Bus Factor Score** estimates the percentage of weighted work still covered after the most exposed owner leaves. Higher is safer. An empty scope has no score.

```text
score = round(100 × (total weight − unassigned weight − worst owner exposure) / total weight)
owner exposure = sum(issue weight × uncovered fraction)
```

- High-priority issues and active blockers weigh 3. Other issues weigh 1. Unassigned work counts as fully exposed.
- A visible page covers 25%, the first direct backup covers 50% and a second covers another 25%. Unverified evidence earns no credit.
- A candidate earns 1 project point, then up to 4 points for contributing to linked pages, 3 for issue participation, 2 for owning related work and 2 for sharing a page, once per signal per issue. Ties favor more covered issues, then a lighter load. A project-only suggestion earns no coverage.
- Jira participants must be active human accounts. For page-only contributors, up to five people are checked against Jira assignability. A single observed page author is a review signal. Always verify access and availability.

## Actions and writes

| Action | Verb | Inputs | Result |
| --- | --- | --- | --- |
| `analyze-bus-factor` | GET | `projectKey` | Score, owners without a backup, source coverage |
| `simulate-absence-blast` | GET | `projectKey`, `assignee` | Orphans, downstream impact and ranked candidates. Use account ID for duplicate names. |
| `find-knowledge-silos` | GET | `projectKey` | High-priority items with no linked page or one observed author, plus unchecked items |
| `publish-handoff-brief` | CREATE | `issueKey` | A structured ADF comment on that issue and a Forge audit record |

Handoffs and watches are Forge records. They do not reassign Jira work, send notifications or add Jira watchers. Saving re-reads permissions and checks the displayed revision. KVS stores the latest project-owner handoff and issue watch with account IDs, issue keys and timestamps. Readers see record time and whether it still matches their scan. Briefs omit other issue keys, page titles and URLs. A five-minute conditional lock guards matching retries. A failed audit update after a successful post is reported separately.

## Local verification

Use Node 24 from the repository root.

```powershell
npm.cmd ci
npm.cmd run check
```

The check rebuilds `static/console/dist` and `static/panel/dist`, runs the backend and UI tests, parses YAML, validates Forge resources and exports, and checks for external permissions. For just the backend, run `node --test tests/graphpulse.test.mjs`. The SDK test uses the installed Forge packages with an in-memory transport. All fixtures live under `tests/`. The shipped interfaces require Jira's Forge Bridge and have no demo-data mode.

The lockfile pins the tested Forge versions. npm overrides select patched releases of three transitive packages, `css-what`, `glob` and `prosemirror-view`. Recheck the overrides when upgrading the Forge SDK.

## Release handoff

The app ID in `manifest.yml` is an unregistered placeholder. The release owner supplies GraphPulse's own app ID. [Teamwork Graph installation requires organization admin permissions](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/). In the target site, verify a known assignment under **Graph only**, follow a real blocker, inspect a linked page, then refresh a saved handoff and watch. Test comment publication only on a designated issue with explicit authorization.

[MIT license](LICENSE)
