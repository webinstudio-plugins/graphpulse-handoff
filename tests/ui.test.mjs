import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { mount } from "../ui/controller.js";
import { renderPanel } from "../ui/detail.js";
import { layout, mapMarkup } from "../ui/map.js";
import { renderProject, rankingDialog, workRows } from "../ui/project.js";
import { analyzeContinuity } from "../src/engine.js";
import { ada, ben, issue, makeGraph, scenario, snapshot, user } from "./fixtures.mjs";

const nextFrame = () => new Promise(resolve => setImmediate(resolve));

async function screen(t, { panel = false, report = scenario(panel ? "OPS-41" : null), saveError = false, loadError = false } = {}) {
  const dom = new JSDOM('<main id="root"></main><div id="announcer"></div>');
  t.after(() => dom.window.close());
  const { document, Event, KeyboardEvent, MouseEvent, HTMLDialogElement } = dom.window;
  HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
  HTMLDialogElement.prototype.close ||= function () { this.open = false; };
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const click = selector => {
    assert.ok($(selector), selector);
    $(selector).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  };
  const input = (selector, value, event = "input") => {
    $(selector).value = value;
    $(selector).dispatchEvent(new Event(event, { bubbles: true }));
  };
  const key = (selector, key) => $(selector).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  const calls = [];
  const opened = [];
  const bridge = {
    open: async path => opened.push(path),
    invoke: async (method, payload) => {
      calls.push({ method, payload });
      if (method.startsWith("get")) {
        if (loadError && calls.length === 1) throw new Error("private Jira failure");
        return structuredClone(report);
      }
      if (saveError) throw new Error("private storage failure");
      return { current: true, at: "2026-12-11T10:15:00Z" };
    },
  };
  const controller = mount($("#root"), bridge, panel ? { render: renderPanel }
    : { render: renderProject, layout, rows: workRows, ranking: rankingDialog });
  await controller.ready;
  return { $, all, click, input, key, calls, opened };
}

test("owner selection is local, highlights the full blast radius and resets without an API call", async t => {
  const { $, all, click, calls } = await screen(t);
  assert.equal(all(".node.owner").length, 4);
  assert.equal(all(".node.ticket").length, 11);
  assert.equal(all(".node.doc").length, 5);
  click(".owner[data-owner=a]");
  assert.equal(all(".ticket.exposed").length, 4);
  assert.equal(all(".ticket.downstream").length, 2);
  assert.equal($(".owner.backup").dataset.owner, "b");
  assert.equal(all("tbody tr").length, 6);
  click("[data-action=ranking]");
  assert.equal(all("dialog li").length, 3);
  assert.match($("dialog li").textContent, /Ben Kim/);
  click("[data-action=close]");
  click("[data-action=reset]");
  assert.equal(all(".ticket.exposed").length, 0);
  assert.deepEqual(calls.map(call => call.method), ["getContinuityMap"]);
});

test("keyboard navigation, pan controls, search, dropdown and issue inspection work together", async t => {
  const { $, all, key, click, input, opened } = await screen(t);
  const initial = $("#network").getAttribute("viewBox");
  click("[data-action=zoom-in]");
  assert.notEqual($("#network").getAttribute("viewBox"), initial);
  click("[data-action=fit]");
  assert.equal($("#network").getAttribute("viewBox"), initial);
  key(".owner[data-owner=a]", "Enter");
  input("[data-control=owner]", "b", "change");
  assert.equal(all(".ticket.exposed").length, 3);
  input("[data-control=filter]", "downstream", "change");
  assert.equal(all("tbody tr").length, 1);
  input("[data-control=search]", "no results");
  assert.ok($(".empty-results"));
  input("[data-control=search]", "client");
  assert.match($("tbody").textContent, /OPS-63/);
  key(".ticket[data-inspect=OPS-55]", " ");
  assert.match($("#dialog-title").textContent, /billing gateway/);
  click("dialog [data-open-issue]");
  assert.deepEqual(opened, ["/browse/OPS-55"]);
});

test("graph-only filtering excludes REST edges and lists all TWG evidence with a truthful request-ID fallback", async t => {
  const { $, all, click } = await screen(t);
  const report = scenario();
  const count = all(".wire").length;
  click("[data-action=graph-links]");
  assert.ok(all(".wire").length < count);
  assert.equal(all(".wire:not(.from-graph)").length, 0);
  click("[data-action=sources]");
  assert.match($("dialog").textContent, /Not returned/);
  click("dialog [data-action=trace]");
  assert.equal(all(".edge-evidence").length, report.graphStatus.twgEdges);
  click("[data-action=close]");
  click(".doc[data-inspect-page='701']");
  assert.match($("dialog").textContent, /Key rotation runbook/);
  assert.match($("dialog").textContent, /Teamwork Graph/);
});

test("record handoff sends only the selected ID and revision, suppresses double-clicks and confirms after success", async t => {
  const { $, click, calls } = await screen(t);
  click("button[data-owner=a]");
  click("[data-action=save]");
  click("[data-action=save]");
  await nextFrame();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, "recordContinuityHandoff");
  assert.deepEqual(calls[1].payload, { ownerId: "a", revision: scenario().owners[0].revision });
  assert.ok($("[data-action=save]").disabled);
  assert.match($(".saved").textContent, /Handoff recorded/);
});

test("issue panel uses the actual neighborhood, opens relative page routes and stores the watch", async t => {
  const { $, click, calls, opened } = await screen(t, { panel: true });
  assert.match($(".owner-context").textContent, /4 of 11/);
  assert.match($(".neighbor-row").textContent, /OPS-55/);
  assert.match($(".panel-backup").textContent, /Ben Kim/);
  click("[data-open-page]");
  assert.deepEqual(opened, ["/wiki/pages/viewpage.action?pageId=701"]);
  click("[data-action=save]");
  await nextFrame();
  assert.deepEqual(calls.map(call => call.method), ["getIssueContext", "assignHandoffWatch"]);
  assert.deepEqual(Object.keys(calls[1].payload), ["revision"]);
  assert.match($(".saved").textContent, /Watch assigned/);
});

test("a failed save never displays confirmation, a retry after load failure recovers", async t => {
  const { $, click } = await screen(t, { loadError: true, saveError: true });
  assert.ok($("[role=alert]"));
  click("[data-action=reload]");
  await nextFrame();
  click("button[data-owner=a]");
  click("[data-action=save]");
  await nextFrame();
  assert.equal($(".saved"), null);
  assert.equal($("[data-action=save]").disabled, false);
  assert.match($("#notice").textContent, /Save not confirmed/);
  assert.doesNotMatch($("#root").textContent, /private/);
});

test("unknown docs, absent graph, empty, unassigned and solo-owner states make no fake claims", async t => {
  const empty = await screen(t, { report: analyzeContinuity(snapshot(makeGraph([]))) });
  assert.ok(empty.$(".empty"));
  assert.equal(empty.$("#network"), null);
  const unassigned = await screen(t, { report: analyzeContinuity(snapshot(makeGraph([issue(1, null)]))) });
  assert.ok(unassigned.$(".no-owner"));
  const graph = makeGraph([issue(1, ada)]);
  graph.issues.get("OPS-1").docsChecked = false;
  const report = analyzeContinuity(snapshot(graph, "OPS-1"));
  Object.assign(report.graphStatus, { twgMode: "unavailable", twgAvailable: false, confluence: "denied" });
  const { $ } = await screen(t, { panel: true, report });
  assert.match($(".source-badge").textContent, /Unavailable/);
  assert.match($(".owner-context").textContent, /Single point of failure/);
  assert.match($(".panel-sections").textContent, /lookup incomplete/);
  assert.equal($("[data-action=save]"), null);
});

test("Jira and Confluence text cannot inject markup, script or an external URL", async t => {
  const attack = '"><img src=x onerror=alert(1)><script>bad()</script>';
  const report = analyzeContinuity(snapshot(makeGraph([
    issue(1, user("a", attack), { summary: attack }), issue(2, ben),
  ], [[701, attack, ben, ["OPS-1"]]])));
  const { $, click, opened } = await screen(t, { report });
  click(".ticket[data-inspect=OPS-1]");
  assert.equal($("#root script, #root [onerror], #root [onclick], #root [style]"), null);
  assert.equal($("#dialog-title").textContent, attack);
  click("dialog [data-open-page]");
  assert.deepEqual(opened, ["/wiki/pages/viewpage.action?pageId=701"]);
});

test("small and crowded graphs place every visible issue and page at finite, non-overlapping coordinates", () => {
  for (const size of [1, 3, 8, 16, 40]) {
    for (const ownerCount of [1, 4, 9]) {
      const items = Array.from({ length: size }, (_, i) => issue(i + 1, user(`owner${i % ownerCount}`)));
      const pages = items.slice(0, 32).map((item, i) => [i + 5, "Title", ada, [item.key]]);
      const report = analyzeContinuity(snapshot(makeGraph(items, pages)));
      const positions = layout(report);
      const points = [...positions.points.values()];
      assert.equal(points.length, size + report.owners.length + report.pages.length);
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        assert.ok(p.x >= p.w && p.y >= p.h && p.x + p.w <= positions.width && p.y + p.h <= positions.height);
        for (const other of points.slice(0, i)) {
          assert.ok(Math.abs(p.x - other.x) >= p.w + other.w || Math.abs(p.y - other.y) >= p.h + other.h);
        }
      }
      assert.doesNotMatch(mapMarkup(report, report.owners[0], false, positions), /NaN|Infinity/);
    }
  }
});
