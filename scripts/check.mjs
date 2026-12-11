import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { validate } from "@forge/manifest";
import { parseDocument } from "yaml";
import * as handlers from "../src/index.js";

const read = path => readFile(path, "utf8");
const yaml = parseDocument(await read("manifest.yml"), { uniqueKeys: true });
assert.deepEqual(yaml.errors, []);
assert.deepEqual(yaml.warnings, []);
const { app, modules, permissions, resources, remotes } = yaml.toJS();
assert.deepEqual(app.runtime, { name: "nodejs24.x", architecture: "arm64", memoryMB: 256 });
assert.equal(remotes, undefined);
assert.deepEqual(Object.keys(permissions), ["scopes"]);
assert.deepEqual(permissions.scopes.toSorted(), [
  "storage:app", "read:jira-work", "write:jira-work", "read:jira-user", "read:confluence-content.all",
  "read:confluence-space.summary", "search:confluence", "read:graph:issue:jira",
  "read:graph:page:confluence", "read:graph:user:atlassian",
].toSorted());
assert.deepEqual(modules.action.map(action => action.key), [
  "analyze-bus-factor", "simulate-absence-blast", "find-knowledge-silos", "publish-handoff-brief",
]);
assert.deepEqual(modules.action.map(action => action.actionVerb), ["GET", "GET", "GET", "CREATE"]);
assert.deepEqual(modules["rovo:agent"][0].actions, modules.action.map(action => action.key));
assert.equal(modules.function.length, 5);
for (const fn of modules.function) {
  const [file, name] = fn.handler.split(".");
  assert.equal(file, "index");
  assert.equal(typeof handlers[name], "function", fn.handler);
}
for (const entry of [...modules.action, ...modules["jira:projectPage"], ...modules["jira:issuePanel"]]) {
  assert.ok(modules.function.some(fn => fn.key === (entry.function || entry.resolver?.function)));
}
console.log("YAML, Node 24 arm64, 10 scopes, Jira modules, Rovo agent, 4 actions and 5 handler exports verified.");

for (const { path } of resources) {
  assert.deepEqual((await readdir(path)).sort(), ["app.css", "app.js", "graphpulse.svg", "index.html"]);
  const html = await read(join(path, "index.html"));
  assert.match(html, /<script src="\.\/app\.js" defer><\/script>/);
  assert.match(html, /href="\.\/app\.css"/);
  assert.doesNotMatch(html, /<style\b|\s(?:style|on\w+)=|(?:src|href)=["'](?:https?:|\/\/)/i);
  assert.doesNotMatch(await read(join(path, "app.css")), /@import|url\s*\(/i);
  assert.doesNotMatch(await read(join(path, "app.js")), /\beval\s*\(|new Function\b|OPS-41|unit\.atlassian\.net/);
  assert.doesNotMatch(await read(join(path, "graphpulse.svg")), /<script|<image|href=/i);
}
for (const name of await readdir("src")) {
  if (!name.endsWith(".js")) continue;
  const source = await read(join("src", name));
  assert.doesNotMatch(source, /ForgeApiPkg\.api\b|\basApp\s*\(|\bfetch\s*\(|\binvokeRemote\s*\(/);
}
const validation = await validate(false);
assert.ok(validation.success, JSON.stringify(validation.errors, null, 2));
assert.deepEqual(validation.errors || [], []);
console.log("Forge manifest validation passed. Both resources are local, with no external permissions or remotes.");
