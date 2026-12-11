import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "graphql";
import { analyzeContinuity, duringAbsence, knowledgeSilos, simulateAbsence } from "../src/engine.js";
import { issueNode, personNode } from "../src/graph.js";
import { PROBE, makeQuery, requestGraph, validQueryName } from "../src/teamwork-graph.js";
import { atlassianReader, pageMentions, remotePageId, siteId, validateKey } from "../src/atlassian.js";
import { continuityStore, revision } from "../src/storage.js";
import { asAction, buildBrief, createService } from "../src/service.js";
import * as entry from "../src/index.js";
import { exerciseSdk } from "./sdk-harness.mjs";
import { ada, ben, cy, dee, user, high, done, issue, page, blocks, makeGraph, snapshot, scenario, memoryKvs } from "./fixtures.mjs";

const analyze = (items, docs) => analyzeContinuity(snapshot(makeGraph(items, docs)));
const context = { cloudId: "abc", accountId: "actor", extension: { project: { key: "OPS" }, issue: { key: "OPS-1" } } };

test("bus factor has no invented score on an empty or completed project", () => {
  for (const items of [[], [issue(1, ada, done)]]) {
    const report = analyze(items);
    assert.equal(report.summary.score, null);
    assert.equal(report.summary.active, 0);
    assert.equal(report.owners.length, 0);
  }
});

test("a single uncovered owner and all-unassigned work both score zero", () => {
  assert.equal(analyze([issue(1, ada), issue(2, ada)]).summary.score, 0);
  const unassigned = analyze([issue(1, null)]);
  assert.equal(unassigned.summary.score, 0);
  assert.deepEqual(unassigned.summary.unassigned, ["OPS-1"]);
  assert.equal(unassigned.owners.length, 0);
});

test("priority weighting, single points and exact 25/50/75 percent outcomes", () => {
  const even = analyze([issue(1, ada), issue(2, ben)]);
  assert.equal(even.summary.score, 50);
  assert.equal(even.summary.singlePoints, 2);
  assert.equal(even.owners[0].backup.overlap, 0);
  const uneven = analyze([issue(1, ada, high), issue(2, ben)]);
  assert.equal(uneven.summary.totalWeight, 4);
  assert.equal(uneven.summary.score, 25);
  const covered = analyze([issue(1, ada), issue(2, ben)], [[88, "Guide", ben, ["OPS-1", "OPS-2"]]]);
  assert.equal(covered.summary.score, 88);
  assert.equal(covered.issues[0].coverage, 75);
});

test("two independent people and visible docs fully cover work, unassigned weight remains lost", () => {
  const item = issue(1, ada, { ...high, creator: ben, reporter: cy });
  const docs = [[88, "Guide", ben, ["OPS-1"]]];
  assert.equal(analyze([item], docs).summary.score, 100);
  assert.equal(analyze([item, issue(2, null)], docs).summary.score, 75);
});

test("blast radius is transitive, directed and safe through cycles and diamonds", () => {
  const report = analyze([
    issue(1, ada, { issuelinks: [blocks(2), blocks(3)] }),
    issue(2, ben, { issuelinks: [blocks(4)] }),
    issue(3, cy, { issuelinks: [blocks(4)] }),
    issue(4, dee, { issuelinks: [blocks(1), blocks(5)] }),
    issue(5, dee, done),
  ]);
  const absence = simulateAbsence(report, " ada PARK ");
  assert.deepEqual(absence.orphaned, ["OPS-1"]);
  assert.deepEqual(absence.downstream, ["OPS-2", "OPS-3", "OPS-4"]);
  assert.equal(report.issues.find(i => i.key === "OPS-4").weight, 3);
  assert.deepEqual(absence.blockers, ["OPS-1"]);
});

test("inward and outward Jira links deduplicate, with evidence from both systems", () => {
  const graph = makeGraph([issue(1, ada, { issuelinks: [blocks(2)] }), issue(2, ben, {
    issuelinks: [{ inwardIssue: { key: "OPS-1" }, type: { name: "Blocks" } }],
  })]);
  graph.connect("blocks", "i/OPS-1", "i/OPS-2", "twg");
  const edges = graph.snapshot().edges.filter(edge => edge.kind === "blocks");
  assert.deepEqual(edges, [{ from: "i/OPS-1", to: "i/OPS-2", kind: "blocks", sources: ["jira", "twg"] }]);
});

test("downstream coverage never counts the absent engineer as an available backup", () => {
  const report = analyze([
    issue(1, ada, { issuelinks: [blocks(2)] }), issue(2, ben, { reporter: ada }), issue(3, cy),
  ]);
  const dependent = report.issues.find(item => item.key === "OPS-2");
  assert.equal(dependent.backup.id, "a");
  const affected = duringAbsence(dependent, "a");
  assert.equal(affected.backup.id, "c");
  assert.equal(affected.direct, 0);
  assert.equal(affected.singlePoint, true);
  assert.deepEqual(simulateAbsence(report, "a").downstreamWithoutBackup, ["OPS-2"]);
  assert.equal(dependent.singlePoint, false);
});

test("page authorship, shared pages and work context rank ahead of background membership", () => {
  const owner = simulateAbsence(scenario(), "a");
  assert.equal(owner.backup.id, "b");
  assert.equal(owner.backup.affinity, 12); // project 1, page 4, adjacent 2, shared 2, contributor 3
  assert.equal(owner.backup.overlap, 2);
  assert.deepEqual(owner.critical, ["OPS-41", "OPS-42"]);
  assert.deepEqual(owner.undocumented, ["OPS-42", "OPS-44"]);
  assert.deepEqual(owner.downstream, ["OPS-55", "OPS-63"]);
  assert.ok(owner.backups.every(candidate => candidate.id !== owner.id));
});

test("a Teamwork Graph-only collaborator changes the backup and the score without double-counting", () => {
  const graph = makeGraph([issue(1, ada, high), issue(2, ben), issue(3, cy)]);
  const before = analyzeContinuity(snapshot(graph));
  graph.connect("contributes", personNode("c"), issueNode("OPS-1"), "twg");
  graph.connect("contributes", personNode("c"), issueNode("OPS-1"), "jira");
  const after = analyzeContinuity(snapshot(graph));
  assert.equal(simulateAbsence(after, "a").backup.id, "c");
  assert.equal(simulateAbsence(after, "a").backup.affinity, 4);
  assert.ok(after.summary.score > before.summary.score);
  assert.equal(after.graphStatus.twgEdges, 1);
});

test("inactive users, app accounts and doc-only users never become backup reviewers", () => {
  const report = analyze([issue(1, ada, { reporter: user("b", "Ben", { active: false }),
    creator: user("c", "Bot", { accountType: "app" }) })], [[89, "Guide", dee, ["OPS-1"]]]);
  assert.equal(report.owners[0].backup, null);
  assert.equal(report.issues[0].singlePoint, true);
});

test("duplicate names require account ID; unknown assignees fail closed", () => {
  const report = analyze([issue(1, ada), issue(2, user("b", ada.displayName))]);
  assert.throws(() => simulateAbsence(report, "Ada Park"), /Multiple/);
  assert.throws(() => simulateAbsence(report, "not in project"), /No active/);
  assert.equal(simulateAbsence(report, "b").id, "b");
});

test("silo detection separates missing, sole author, shared editing, incomplete and low priority", () => {
  const graph = makeGraph([issue(1, ada, high), issue(2, ada, high), issue(3, ben, high),
    issue(4, cy, high), issue(5, cy)], [[20, "Runbook", ada, ["OPS-2"]], [21, "Spec", ada, ["OPS-3"], cy]]);
  graph.issues.get("OPS-4").docsChecked = false;
  const result = knowledgeSilos(analyzeContinuity(snapshot(graph)));
  assert.deepEqual(result.silos.map(i => i.key), ["OPS-1", "OPS-2"]);
  assert.equal(result.silos[1].authorId, "a");
  assert.deepEqual(result.unchecked, ["OPS-4"]);
});

test("GraphQL documents parse and use exactly one valid named operation for every batch size", () => {
  const documents = [PROBE];
  for (const kind of ["assigned", "updated", "blocks", "linked", "authors"]) {
    for (let n = 1; n <= 5; n++) documents.push(makeQuery(kind, n));
  }
  for (const query of documents) {
    assert.equal(validQueryName(query), true);
    const { definitions } = parse(query);
    assert.equal(definitions.length, 1);
    assert.match(definitions[0].name.value, /^webin_[A-Za-z]{4,}$/);
    assert.equal(definitions[0].operation, "query");
  }
  for (const bad of ["{ __typename }", "query ab_work { x }", "query abc_xyz { x }",
    "query abcWork { x }", "mutation abc_work { x }", PROBE + PROBE, "query webin_work {"]) {
    assert.equal(validQueryName(bad), false);
  }
  assert.equal(validQueryName("query abc_work { x }"), true);
  assert.throws(() => makeQuery("assigned", 6));
});

test("site, Jira keys and Confluence matches are strictly scoped", () => {
  assert.equal(siteId({ installContext: "ari:cloud:jira:tenant:project/1" }), "tenant");
  assert.equal(siteId({}, { contexts: [{ cloudId: "tenant" }] }), "tenant");
  assert.equal(validateKey(" ops-1 ", "issue"), "OPS-1");
  assert.throws(() => validateKey('OPS" OR project = "XX'));
  assert.throws(() => validateKey("OPS-2/../admin", "issue"));
  assert.deepEqual(pageMentions(page(1, "OPS-10", ada, "<p>ops-12</p>"), ["OPS-1", "OPS-12"]), ["OPS-12"]);
  const link = url => remotePageId({ object: { url } }, "https://unit.atlassian.net");
  assert.equal(link("https://elsewhere.atlassian.net/wiki/pages/45"), null);
  assert.equal(link("/wiki/pages/viewpage.action?pageId=89"), "89");
  assert.equal(link("/wiki/spaces/OPS/pages/45/Title"), "45");
  assert.equal(link("javascript:alert(1)"), null);
});

test("requestGraph keeps genuine IDs and partial data, rejects unnamed operations before sending", async () => {
  const response = Response.json({ data: { n0: { edges: [] } }, errors: [{ message: "private" }],
    extensions: { gateway: { request_id: "trace-42" } } });
  const api = { asUser: () => ({ requestTeamworkGraph: async () => response }) };
  const result = await requestGraph(api, makeQuery("assigned", 1), { id0: "ari" });
  assert.equal(result.requestId, "trace-42");
  assert.equal(result.error, true);
  assert.deepEqual(result.data.n0.edges, []);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  await assert.rejects(requestGraph(api, "{ __typename }"), /named/);
});

function fakeAtlassian({ mode, rows = [issue(1, ada, high), issue(2, ben), issue(3, cy)],
  searchDenied = false, confluenceDenied = false, assignable = [] } = {}) {
  const calls = [];
  const comments = [];
  const route = (strings, ...values) => strings.map((s, i) => s + (i < values.length ? encodeURIComponent(values[i]) : "")).join("");
  const api = { asUser: () => ({
    async requestJira(path, options = {}) {
      calls.push({ path, options });
      if (path.startsWith("/rest/api/3/user/assignable/search?")) return Response.json(assignable);
      if (path === "/rest/api/3/search/jql") {
        if (searchDenied) return new Response(null, { status: 403 });
        return Response.json({ issues: rows });
      }
      if (path.endsWith("/comment")) {
        comments.push({ path, ...JSON.parse(options.body) });
        return Response.json({ id: "123456" }, { status: 201 });
      }
      if (path.endsWith("/remotelink")) {
        return Response.json(path.includes("OPS-1/") ? [{ object: { url: "https://unit.atlassian.net/wiki/spaces/OPS/pages/90/Runbook" } }] : []);
      }
      const key = path.split("/").at(-1).split("?")[0];
      const item = rows.find(row => row.key === key);
      return item ? Response.json(item) : new Response(null, { status: 404 });
    },
    async requestConfluence(path) {
      calls.push({ path });
      if (confluenceDenied) return new Response(null, { status: 403 });
      return Response.json({ results: [page(90, "Runbook", ben), page(91, "OPS-2 spec", cy),
        page(92, "OPS-10 should not match", cy)] });
    },
    async requestTeamworkGraph(query, variables) {
      calls.push({ query, variables });
      if (mode === "down") throw new Error("unavailable");
      if (query === PROBE) return Response.json({ data: { __typename: "Query" } }, { headers: { "x-request-id": "probe-id" } });
      if (mode === "drift") return Response.json({ errors: [{ message: "Unknown field" }] });
      const data = {};
      const issueAri = id => ({ id: `ari:cloud:jira:abc:issue/${id}` });
      for (const [key, ari] of Object.entries(variables)) {
        let nodes = [];
        if (query.includes("userAssignedWork") && ari.endsWith("/a")) nodes = [issueAri(1001), issueAri(1002)];
        if (query.includes("sharedWork") && ari.endsWith("/c")) {
          nodes = [issueAri(1001), { id: "ari:cloud:jira:other:issue/1002" }, issueAri(9999)];
        }
        if (query.includes("linkedContext") && ari.endsWith("/1001")) nodes = [issueAri(1002)];
        if (query.includes("pageContributors") && ari.endsWith("/90")) nodes = [{ id: "ari:cloud:identity::user/c", accountId: "c", name: "Cy Chen" }, null];
        data[key.replace("id", "n")] = { edges: nodes.map(node => ({ node })), pageInfo: { hasNextPage: false } };
      }
      return Response.json({ data }, { headers: { "atl-traceid": "work-trace" } });
    },
  }) };
  return { reader: atlassianReader({ api, route }), calls, comments };
}

test("full Jira, Confluence and TWG ingestion contributes real edges, rejects foreign nodes, preserves partial results", async () => {
  const { reader, calls } = fakeAtlassian();
  const report = analyzeContinuity(await reader.read({ projectKey: "ops", context }));
  const item = report.issues.find(i => i.key === "OPS-1");
  assert.equal(item.backup.id, "c");
  assert.equal(item.soleAuthorId, null);
  assert.deepEqual(item.blocks, ["OPS-2"]);
  assert.deepEqual(item.docs, ["90"]);
  assert.equal(report.pages.length, 2);
  assert.equal(report.graphStatus.twgAvailable, true);
  assert.equal(report.graphStatus.twgMode, "partial");
  assert.equal(report.graphStatus.twgRequestId, "work-trace");
  assert.equal(report.graphStatus.twgEdges, 4);
  assert.equal(report.graphStatus.graphEdges, report.edges.length);
  assert.equal(report.graphStatus.graphNodes, 8);
  assert.ok(!report.edges.some(e => e.from === "p/c" && e.to === "i/OPS-2" && e.kind === "contributes"));
  assert.equal(report.edges.filter(e => e.kind === "owns").length, 3);
  const cql = calls.find(call => call.path?.startsWith("/wiki/rest/api/content/search"));
  assert.ok(decodeURIComponent(cql.path).includes('text ~ "\\"OPS-1\\""'));
  assert.match(decodeURIComponent(cql.path), /id IN \(90\)/);
  assert.ok(calls.filter(call => call.query).every(call => validQueryName(call.query)));
  assert.ok(calls.some(c => c.variables?.id0 === "ari:cloud:identity::user/a"));
  assert.ok(calls.some(c => c.variables?.id0 === "ari:cloud:confluence:abc:page/90"));
});

test("a successful probe and rejected preview fields never count REST edges as TWG", async () => {
  const { reader } = fakeAtlassian({ mode: "drift" });
  const report = await reader.read({ projectKey: "OPS", context });
  assert.equal(report.graphStatus.twgAvailable, true);
  assert.equal(report.graphStatus.twgMode, "probe-only");
  assert.equal(report.graphStatus.twgRequestId, "probe-id");
  assert.equal(report.graphStatus.twgEdges, 0);
  assert.equal(report.graphStatus.twgNodes, 0);
  assert.ok(report.graphStatus.graphEdges > 0);
  assert.equal(report.pages.length, 2);
});

test("a TWG page contributor can cover a single-owner project after Jira verifies assignability", async () => {
  const rows = [issue(1, ada)];
  const candidate = { ...cy, accountType: "atlassian" };
  const { reader, calls } = fakeAtlassian({ rows, assignable: [candidate] });
  const report = analyzeContinuity(await reader.read({ projectKey: "OPS", context }));
  assert.equal(report.owners[0].backup.id, "c");
  assert.equal(report.owners[0].backup.reasons.pages, 1);
  assert.ok(calls.some(c => c.path?.includes("project=OPS&accountId=c&maxResults=1")));
  for (const assignable of [[], [{ ...candidate, active: false }], [{ ...candidate, accountType: "app" }]]) {
    const other = fakeAtlassian({ rows, assignable });
    const scan = analyzeContinuity(await other.reader.read({ projectKey: "OPS", context }));
    assert.equal(scan.owners[0].backup, null);
  }
});

test("mandatory Jira reads let the Forge consent signal reach the platform", async () => {
  const consent = Object.assign(new Error("Consent required"), { name: "NEEDS_AUTHENTICATION_ERR" });
  const reader = atlassianReader({ route: () => "", api: { asUser: () => ({ requestJira: () => { throw consent; } }) } });
  await assert.rejects(reader.read({ projectKey: "OPS", context }), error => error === consent);
  await assert.rejects(asAction(async () => { throw consent; })(), error => error === consent);
});

test("Jira-only mode marks inaccessible documentation unknown and never invents telemetry", async () => {
  const { reader } = fakeAtlassian({ mode: "down", confluenceDenied: true });
  const report = analyzeContinuity(await reader.read({ projectKey: "OPS", context }));
  assert.equal(report.graphStatus.twgAvailable, false);
  assert.equal(report.graphStatus.twgRequestId, null);
  assert.equal(report.graphStatus.confluence, "denied");
  assert.equal(report.summary.unchecked, 3);
  assert.equal(report.summary.missing, 0);
  assert.deepEqual(knowledgeSilos(report), { silos: [], unchecked: ["OPS-1"] });
});

test("a denied project scan is never rendered as empty, while a readable focused issue can still load", async () => {
  const { reader } = fakeAtlassian({ mode: "down", searchDenied: true });
  await assert.rejects(reader.read({ projectKey: "OPS", context }), /Jira access/);
  const report = await reader.read({ issueKey: "OPS-1", context });
  assert.equal(report.graphStatus.searchFailed, true);
  assert.equal(report.issues.length, 1);
  await assert.rejects(reader.read({ issueKey: "OPS-99", context }), /Could not read this issue/);
});

test("focus stays visible when the project scan has more work than its budget", async () => {
  const rows = Array.from({ length: 45 }, (_, i) => issue(i + 1, ada));
  const { reader } = fakeAtlassian({ mode: "down", rows });
  const report = await reader.read({ issueKey: "OPS-45", context });
  assert.equal(report.issues.length, 40);
  assert.equal(report.issues[0].key, "OPS-45");
  assert.equal(report.graphStatus.truncated, true);
});

function setup(options = {}) {
  const { reader, calls, comments } = fakeAtlassian(options);
  const kvs = memoryKvs();
  const store = continuityStore(kvs, () => "2026-12-11T12:00:00Z");
  const { actions, ui } = createService({ reader, store, currentActor: async () => "verified-user" });
  const rovo = Object.fromEntries(Object.entries(actions).map(([key, run]) => [key, asAction(run)]));
  return { reader, store, kvs, calls, comments, rovo, ui };
}

test("recording a project handoff persists only server-computed fields and survives a refresh", async () => {
  const { ui, kvs } = setup();
  const report = await ui.getContinuityMap({ context });
  const owner = report.owners.find(o => o.id === "a");
  const record = await ui.recordContinuityHandoff({ context, payload: {
    projectKey: "WRONG", actor: "spoof", ownerId: owner.id, revision: owner.revision, backupId: "spoof",
  } });
  assert.equal(record.current, true);
  const saved = [...kvs.rows.values()][0];
  assert.equal(saved.projectKey, "OPS");
  assert.equal(saved.actor, "actor");
  assert.equal(saved.backupId, owner.backup.id);
  const next = await ui.getContinuityMap({ context });
  assert.deepEqual(next.owners.find(o => o.id === "a").record, { current: true, at: saved.at });
  assert.ok(!JSON.stringify(next).includes("spoof"));
});

test("handoff watch is sticky, issue-scoped and rejects stale revisions or anonymous writes", async () => {
  const { ui, kvs } = setup();
  const report = await ui.getIssueContext({ context, payload: { issueKey: "OPS-2" } });
  const item = report.issues.find(i => i.key === "OPS-1");
  assert.equal(item.revision, revision(item));
  await assert.rejects(ui.assignHandoffWatch({ context, payload: { revision: "stale" } }), /changed/);
  await assert.rejects(ui.assignHandoffWatch({ context: { ...context, accountId: null }, payload: { revision: item.revision } }), /signed-in/);
  assert.equal(kvs.rows.size, 0);
  await ui.assignHandoffWatch({ context, payload: { revision: item.revision, issueKey: "OPS-2" } });
  assert.deepEqual([...kvs.rows.values()][0].issueKeys, ["OPS-1"]);
  const next = await ui.getIssueContext({ context });
  assert.equal(next.issues.find(i => i.key === "OPS-1").record.current, true);
});

test("Rovo analysis, absence and silo actions report scoped results and missing inputs", async () => {
  const { rovo, comments } = setup({ mode: "drift" });
  const payload = { projectKey: "ops" };
  const audit = await rovo.analyzeBusFactor(payload, context);
  assert.equal(audit.active, 3);
  assert.equal(audit.graphStatus.twgMode, "probe-only");
  assert.ok(audit.singlePointOwners.includes(cy.displayName));
  const blast = await rovo.simulateAbsenceBlast({ ...payload, assignee: "Ada Park" }, context);
  assert.equal(blast.backup.name, "Ben Kim");
  assert.deepEqual(blast.orphaned, ["OPS-1"]);
  const silos = await rovo.findKnowledgeSilos(payload, context);
  assert.equal(silos.silos[0].authorId, "b");
  assert.equal((await rovo.simulateAbsenceBlast(payload, context)).ok, false);
  for (const handler of Object.values(rovo)) assert.equal((await handler({})).ok, false);
  assert.equal(comments.length, 0);
});

test("Rovo CREATE posts one redacted ADF brief with audit metadata, a matching retry is deduplicated", async () => {
  const { rovo, comments, kvs } = setup();
  const payload = { issueKey: "OPS-1", actor: "spoof" };
  const result = await rovo.publishHandoffBrief(payload, context);
  assert.equal(result.ok, true);
  assert.equal(result.auditSaved, true);
  assert.equal(result.commentId, "123456");
  assert.equal((await rovo.publishHandoffBrief(payload, context)).duplicate, true);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].path, "/rest/api/3/issue/OPS-1/comment");
  assert.equal(comments[0].body.type, "doc");
  assert.equal(comments[0].body.content[0].type, "heading");
  assert.match(JSON.stringify(comments[0].body), /Continuity Handoff Brief/);
  assert.doesNotMatch(JSON.stringify(comments[0].body), /OPS-2|Runbook|spoof|https:/);
  const audit = [...kvs.rows].find(([k]) => k.startsWith("gp:v1:brief:"))[1];
  assert.equal(audit.actor, "actor");
  assert.equal(audit.state, "posted");
  assert.equal(audit.commentId, "123456");
  assert.equal(buildBrief(scenario("OPS-41")).version, 1);
});

test("audit failure after a successful comment is disclosed without replaying the POST", async () => {
  const { rovo, kvs, comments } = setup();
  const set = kvs.set;
  kvs.set = (key, value, options) => {
    if (key.startsWith("gp:v1:brief:") && value.state === "posted") return Promise.reject(new Error("storage unavailable"));
    return set(key, value, options);
  };
  const result = await rovo.publishHandoffBrief({ issueKey: "OPS-1" }, context);
  assert.equal(result.ok, true);
  assert.equal(result.auditSaved, false);
  assert.match(result.warning, /Do not repost/);
  assert.equal(comments.length, 1);
});

test("failed write reservations never post and uncertain comments are guarded against immediate replay", async () => {
  const { store, kvs } = setup();
  let sends = 0;
  const params = { issueKey: "OPS-1", actor: "a", body: {}, postComment: async () => { sends++; throw new Error(); } };
  const set = kvs.set;
  kvs.set = async () => { throw new Error("offline"); };
  await assert.rejects(store.publish(params), /No comment was sent/);
  assert.equal(sends, 0);
  kvs.set = set;
  await assert.rejects(store.publish(params), /could not be confirmed/);
  await assert.rejects(store.publish(params), /attempted recently/);
  assert.equal(sends, 1);
});

test("actual Forge namespace imports load and all five exports can be invoked under Node 24", async () => {
  assert.deepEqual(Object.keys(entry).sort(), ["analyzeBusFactor", "findKnowledgeSilos", "handler", "publishHandoffBrief", "simulateAbsenceBlast"]);
  for (const [key, handler] of Object.entries(entry)) {
    if (key === "handler") continue;
    assert.equal((await handler({})).ok, false);
  }
  await assert.rejects(entry.handler({ call: { functionKey: "getContinuityMap" }, context: { extension: {} } }), /project key/);
});

test("real Forge SDK transport contract covers all four resolvers, graph routing, KVS and Rovo", async () => {
  const result = await exerciseSdk(entry);
  assert.ok(result.graphRequests > 0);
  assert.equal(result.storedKeys, 4);
});
