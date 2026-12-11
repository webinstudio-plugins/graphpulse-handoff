import { invoke, router, view } from "@forge/bridge";
import { mount } from "./controller.js";
import "./shared.css";

export function start(renderer) {
  void view.theme.enable().catch(() => { /* Fall back to the system color scheme. */ });
  return mount(document.getElementById("root"), { invoke, open: path => router.open(path) }, renderer);
}
