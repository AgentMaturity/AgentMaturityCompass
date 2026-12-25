// The way to the page What leaves this computer.
import { btn } from "../../look/kit.js";

export const leaves = {
  id: "leaves", group: "privacy", everybody: true,
  lines: () => [{ title: "What leaves this computer", text: "AMC sends nothing to its maker. See what goes to your AIs and other places.",
    control: btn("Show it", { to: "./leaves" }), find: "privacy telemetry tracking data sent internet network upload cloud company" }]
};
