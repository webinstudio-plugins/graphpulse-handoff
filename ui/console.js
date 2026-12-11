import { start } from "./start.js";
import { layout } from "./map.js";
import { rankingDialog, renderProject, workRows } from "./project.js";
import "./project.css";
import "./network.css";

start({ render: renderProject, layout, rows: workRows, ranking: rankingDialog });
