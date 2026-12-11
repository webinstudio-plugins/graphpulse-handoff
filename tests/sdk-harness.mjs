import assert from "node:assert/strict";
import { issue, ada, ben, blocks, high, page } from "./fixtures.mjs";

// Exercise real Forge routing, serialized requests, Resolver context and KVS
// encoding at the SDK's transport boundary, without a tenant or any credentials.
export async function exerciseSdk(entry) {
  const existingRuntime = globalThis.__forge_runtime__;
  const existingTransport = globalThis.__forge_fetch__;
  const localFlag = process.env.FORGE_LOCAL_STORAGE;
  const ari = "ari:cloud:jira:abc:site/abc";
  const rows = [issue(1, ada, { ...high, issuelinks: [blocks(2)] }), issue(2, ben)];
  const kvs = new Map();
  const calls = [];
  const principal = { accountId: "actor" };
  const context = { extension: { project: { key: "OPS" }, issue: { key: "OPS-1" } } };
  const handler = (functionKey, payload) => entry.handler({ call: { functionKey, payload }, context },
    { principal, installContext: ari });
  const actionContext = { principal, installContext: ari };
  const json = data => Response.json(data);
  try {
    delete process.env.FORGE_LOCAL_STORAGE;
    globalThis.__forge_runtime__ = { contextAri: ari };
    globalThis.__forge_fetch__ = async (route, path, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ route, path, body, headers: init.headers });
      if (route.type === "kvs") {
        if (path === "/api/v1/batch/get") {
          return json({ successfulKeys: body.filter(({ key }) => kvs.has(key))
            .map(({ key }) => ({ key, value: kvs.get(key) })), failedKeys: [] });
        }
        if (path === "/api/v1/get") return json({ key: body.key, value: kvs.get(body.key) });
        if (path === "/api/v1/set") {
          kvs.set(body.key, body.value);
          return new Response(null, { status: 204 });
        }
      }
      if (path === "/graphql/twg") {
        const data = {};
        if (body.query.includes("__typename")) data.__typename = "Query";
        for (const [id, subject] of Object.entries(body.variables)) {
          const assigned = body.query.includes("atlassianUserAssignedJiraWorkItems") && subject.endsWith("/a");
          data[id.replace("id", "n")] = { edges: assigned ? [{ node: { id: "ari:cloud:jira:abc:issue/1001" } }] : [] };
        }
        return Response.json({ data }, { headers: { "x-request-id": "sdk-request" } });
      }
      if (path === "/rest/api/3/search/jql") return json({ issues: rows });
      if (path.endsWith("/remotelink")) return json([]);
      if (path.startsWith("/rest/api/3/issue/OPS-1?fields=")) return json(rows[0]);
      if (path.startsWith("/wiki/rest/api/content/search?")) return json({ results: [page(21, "OPS-1", ben)] });
      if (path === "/rest/api/3/issue/OPS-1/comment") return json({ id: "comment-1" });
      throw new Error("Unexpected transport path");
    };

    const map = await handler("getContinuityMap");
    assert.equal(map.projectKey, "OPS");
    assert.equal(map.graphStatus.twgMode, "live");
    assert.equal(map.graphStatus.twgEdges, 1);
    assert.equal(map.graphStatus.twgRequestId, "sdk-request");
    assert.equal(map.graphStatus.confluence, "checked");
    assert.equal(map.graphStatus.storagePartial, undefined);
    const owner = map.owners.find(o => o.id === "a");
    await handler("recordContinuityHandoff", { ownerId: "a", revision: owner.revision });
    assert.ok((await handler("getContinuityMap")).owners.find(o => o.id === "a").record.current);
    const panel = await handler("getIssueContext");
    const item = panel.issues.find(i => i.key === panel.focusKey);
    await handler("assignHandoffWatch", { revision: item.revision });
    assert.ok((await handler("getIssueContext")).issues.find(i => i.key === "OPS-1").record.current);

    const project = { projectKey: "OPS" };
    assert.equal((await entry.analyzeBusFactor(project, actionContext)).active, 2);
    assert.equal((await entry.simulateAbsenceBlast({ ...project, assignee: "a" }, actionContext)).backup.id, "b");
    assert.equal((await entry.findKnowledgeSilos(project, actionContext)).silos[0].key, "OPS-1");
    assert.equal((await entry.publishHandoffBrief({ issueKey: "OPS-1" }, actionContext)).commentId, "comment-1");
    assert.ok([...kvs.values()].some(record => record.actor === "actor" && record.commentId === "comment-1"));
    assert.equal(calls.filter(call => call.path.endsWith("/comment")).length, 1);
    assert.equal(calls.find(call => call.path.endsWith("/comment")).body.body.type, "doc");
    assert.ok(calls.every(({ route }) => route.type === "kvs" || route.provider === "user"));
    const graphs = calls.filter(call => call.path === "/graphql/twg");
    assert.ok(graphs.length > 0);
    assert.ok(graphs.every(call => call.route.remote === "stargate" && call.headers["X-Query-Context"] === ari));
    assert.ok(graphs.every(call => /^query webin_[A-Za-z]{4,}/.test(call.body.query)));
    assert.ok(calls.some(call => call.path.includes("cql=type%20%3D%20page")));
    return { graphRequests: graphs.length, storedKeys: kvs.size };
  } finally {
    if (existingRuntime === undefined) delete globalThis.__forge_runtime__;
    else globalThis.__forge_runtime__ = existingRuntime;
    if (existingTransport === undefined) delete globalThis.__forge_fetch__;
    else globalThis.__forge_fetch__ = existingTransport;
    if (localFlag !== undefined) process.env.FORGE_LOCAL_STORAGE = localFlag;
  }
}
