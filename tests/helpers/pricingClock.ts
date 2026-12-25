import { afterEach, beforeEach, vi } from "vitest";

/** Unit examples use the published December schedule. Release checks always use the actual date. */
export function decemberPriceFixtures() {
  beforeEach(() => { vi.setSystemTime(new Date("2026-12-14T12:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });
}
