import { expect } from "vitest";
import type { FakeElement } from "./fakeDom.js";

function words(node: FakeElement): string {
  if (node.hidden || node.getAttribute("aria-hidden") === "true" || ["INPUT", "SELECT", "TEXTAREA"].includes(node.tagName)) return "";
  return node.children.length ? node.children.map(words).join(" ").trim() : node.textContent.trim();
}

export function checkPageMarkup(root: FakeElement): void {
  expect(root.querySelectorAll("h1")).toHaveLength(1);
  let previous = 0;
  for (const heading of root.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    const level = Number(heading.tagName.slice(1));
    expect(words(heading), heading.tagName).not.toBe("");
    expect(level, heading.textContent).toBeLessThanOrEqual(previous + 1);
    previous = level;
  }

  const labels = root.querySelectorAll("label");
  for (const field of root.querySelectorAll("input,select,textarea,button")) {
    if (field.tagName === "INPUT" && field.getAttribute("type") === "hidden") continue;
    if (field.getAttribute("aria-label")?.trim()) continue;
    const ids = field.getAttribute("aria-labelledby")?.split(/\s+/);
    if (ids?.some(id => {
      const target = field.ownerDocument.getElementById(id);
      return target && words(target);
    })) continue;
    if (field.tagName === "BUTTON") {
      expect(words(field), "button#" + field.id).not.toBe("");
      continue;
    }
    const named = labels.some(label => {
      const target = label.getAttribute("for");
      return (target !== null ? field.id && target === field.id : label.querySelector("input,select,textarea") === field)
        && words(label);
    });
    expect(named, field.tagName + "#" + field.id).toBe(true);
  }
}
