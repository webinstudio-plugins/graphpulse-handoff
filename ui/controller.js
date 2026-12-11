import { icon, scoreDialog, sourcesDialog } from "./common.js";
import { graphEvidence, issueDialog, pageDialog } from "./detail.js";

export function mount(root, bridge, renderer) {
  const doc = root.ownerDocument;
  const state = {
    report: null, selected: null, graphOnly: false, saving: false,
    map: null, filter: "all", search: "", zoom: 1, x: 0, y: 0,
  };
  const panel = !renderer.layout;
  const announcer = doc.getElementById("announcer");
  let loading = false;
  let drag = null;

  function announce(message) {
    if (announcer) announcer.textContent = message;
  }

  function notify(message) {
    const node = root.querySelector("#notice");
    if (node) {
      node.hidden = false;
      node.textContent = message;
      node.scrollIntoView?.({ block: "nearest" });
    }
  }

  function dialog(html) {
    const modal = root.querySelector("dialog");
    modal.innerHTML = `<button class="square close" data-action="close" aria-label="Close dialog">${icon("close", 18)}</button>${html}`;
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
    modal.querySelector(".close").focus({ preventScroll: true });
  }

  function updateView() {
    const svg = root.querySelector("#network");
    if (!svg) return;
    const { width, height } = state.map;
    const w = width / state.zoom, h = height / state.zoom;
    const limit = (v, range) => Math.max(-range, Math.min(range, v));
    state.x = limit(state.x, (width - w) / 2 + w / 4);
    state.y = limit(state.y, (height - h) / 2 + h / 4);
    svg.setAttribute("viewBox", `${(width - w) / 2 + state.x} ${(height - h) / 2 + state.y} ${w} ${h}`);
    root.querySelector('[data-action="zoom-out"]').disabled = state.zoom <= 1;
    root.querySelector('[data-action="zoom-in"]').disabled = state.zoom >= 6;
  }

  function render(focus) {
    root.innerHTML = `<div id="notice" role="alert" hidden></div>${renderer.render(state)}
      <dialog aria-labelledby="dialog-title"></dialog>`;
    updateView();
    if (focus) root.querySelector(focus)?.focus({ preventScroll: true });
  }

  function resetView() {
    Object.assign(state, { zoom: 1, x: 0, y: 0 });
  }

  function select(ownerId) {
    if (panel || state.saving) return;
    const selected = state.report.owners.find(owner => owner.id === ownerId) || null;
    Object.assign(state, { selected, filter: "all", search: "", graphOnly: false });
    resetView();
    root.querySelector("dialog[open]")?.close();
    render(selected ? '[data-control="owner"]' : '[data-owner]');
    if (selected) {
      announce(`${selected.name} absent. ${selected.count} orphaned, ${selected.downstream.length} downstream.`);
      if (doc.defaultView.innerWidth < 880) root.querySelector(".sidebar")?.scrollIntoView?.({ block: "nearest" });
    } else announce("Simulation reset.");
  }

  async function load() {
    if (loading || state.saving) return;
    loading = true;
    root.setAttribute("aria-busy", "true");
    root.innerHTML = `<div class="loading" role="status"><img src="./graphpulse.svg" alt="" width="36" height="36">
      <b>Mapping dependencies…</b><span>Checking Jira, Confluence and Teamwork Graph</span></div>`;
    try {
      const report = await bridge.invoke(panel ? "getIssueContext" : "getContinuityMap");
      Object.assign(state, { report, map: renderer.layout?.(report), graphOnly: false, filter: "all", search: "",
        selected: report.owners.find(o => o.id === state.selected?.id) || null });
      resetView();
      render();
      announce("Continuity data updated.");
    } catch {
      root.innerHTML = `<div class="loading" role="alert">${icon("warning", 26)}
        <b>Couldn’t load visible Jira work</b>
        <span>Check Jira access and app consent, then refresh.</span>
        <button class="plain" data-action="reload">Try again</button></div>`;
    } finally {
      root.setAttribute("aria-busy", "false");
      loading = false;
    }
  }

  async function save() {
    const item = panel ? state.report.issues.find(i => i.key === state.report.focusKey) : state.selected;
    if (!item || item.record?.current || state.saving) return;
    state.saving = true;
    const button = root.querySelector('[data-action="save"]');
    button.disabled = true;
    button.textContent = "Saving…";
    root.querySelector(".reload").disabled = true;
    const picker = root.querySelector('[data-control="owner"]');
    if (picker) picker.disabled = true;
    let error = "";
    try {
      const payload = panel ? { revision: item.revision } : { ownerId: item.id, revision: item.revision };
      const record = await bridge.invoke(panel ? "assignHandoffWatch" : "recordContinuityHandoff", payload);
      if (!record?.current || !record.at) throw new Error("No valid record returned.");
      item.record = record;
      announce(panel ? "Handoff watch assigned." : "Continuity handoff recorded.");
    } catch {
      error = "Save not confirmed. Refresh to check for changed ownership or evidence, then retry.";
    } finally {
      state.saving = false;
      render();
      if (error) notify(error);
    }
  }

  async function openPath(path) {
    try { await bridge.open(path); }
    catch { notify("Could not open this item. Check your access and try again."); }
  }

  root.addEventListener("click", event => {
    const target = event.target.closest("button, [role=button]");
    if (!target || target.disabled || loading) return;
    const { action, owner, inspect, inspectPage, openIssue, openPage } = target.dataset;
    const { report } = state;
    if (openIssue && report.issues.some(i => i.key === openIssue)) return openPath(`/browse/${encodeURIComponent(openIssue)}`);
    if (openPage && report.pages.some(p => p.id === openPage)) return openPath(`/wiki/pages/viewpage.action?pageId=${encodeURIComponent(openPage)}`);
    if (inspect) return dialog(issueDialog(report, inspect, state.selected?.id));
    if (inspectPage) return dialog(pageDialog(report, inspectPage));
    if (owner) return select(owner);
    switch (action) {
      case "reload": return load();
      case "reset": return select(null);
      case "save": return save();
      case "sources": return dialog(sourcesDialog(report));
      case "trace": return dialog(graphEvidence(report));
      case "score": return dialog(scoreDialog(report));
      case "ranking": return dialog(renderer.ranking(state.selected));
      case "close": return root.querySelector("dialog").close();
      case "review": {
        const work = root.querySelector("#work");
        work.focus({ preventScroll: true });
        work.scrollIntoView?.({ block: "start" });
        return;
      }
      case "all-links":
      case "graph-links":
        state.graphOnly = action === "graph-links";
        return render(`[data-action="${action}"]`);
      case "fit": resetView(); break;
      case "zoom-in": state.zoom = Math.min(6, state.zoom * 1.35); break;
      case "zoom-out":
        state.zoom = Math.max(1, state.zoom / 1.35);
        if (state.zoom === 1) resetView();
        break;
      default: return;
    }
    updateView();
  });

  root.addEventListener("keydown", event => {
    const node = event.target.closest(".node[role=button]");
    if (node && ["Enter", " "].includes(event.key)) {
      event.preventDefault();
      node.dispatchEvent(new doc.defaultView.MouseEvent("click", { bubbles: true }));
    }
  });

  function filterTable() {
    root.querySelector(".table-scroll").innerHTML = renderer.rows(state);
  }

  root.addEventListener("input", event => {
    if (event.target.dataset.control !== "search") return;
    state.search = event.target.value;
    filterTable();
  });
  root.addEventListener("change", event => {
    if (event.target.dataset.control === "owner") select(event.target.value);
    if (event.target.dataset.control === "filter") {
      state.filter = event.target.value;
      filterTable();
    }
  });

  root.addEventListener("pointerdown", event => {
    const svg = event.target.closest("#network");
    if (!svg || event.target.closest(".node") || event.button !== 0) return;
    const scale = svg.getScreenCTM()?.a || 1;
    drag = { svg, id: event.pointerId, x: event.clientX, y: event.clientY, ox: state.x, oy: state.y, scale };
    svg.setPointerCapture(event.pointerId);
    svg.classList.add("dragging");
  });
  root.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return;
    state.x = drag.ox - (event.clientX - drag.x) / drag.scale;
    state.y = drag.oy - (event.clientY - drag.y) / drag.scale;
    updateView();
  });
  root.addEventListener("lostpointercapture", () => { drag?.svg.classList.remove("dragging"); drag = null; });

  return { ready: load(), reload: load };
}
