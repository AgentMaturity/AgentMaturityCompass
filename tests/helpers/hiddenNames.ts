import { vi } from "vitest";

/** Whether the fence of this build closes names for commands. A test may say yes before the fence can do it here. */
export const names = { hides: false };
vi.mock("../../src/sandbox/fenceFields.js", async (original) => {
  const real = await original<typeof import("../../src/sandbox/fenceFields.js")>();
  return { ...real, get FENCE_HIDES_NAMES() { return names.hides; }, hiddenNamesFor: (fence: Parameters<typeof real.hiddenNamesFor>[0]) => real.hiddenNamesFor(fence, names.hides) };
});
