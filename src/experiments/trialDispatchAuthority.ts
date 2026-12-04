import { AsyncLocalStorage } from "node:async_hooks";

// Follow only the currently admitted Studio trial through native retries, nested tools and async waits.
const authority = new AsyncLocalStorage<{
  active: boolean;
  assertCurrent: () => void;
}>();

export async function withTrialDispatchAuthority<T>(
  assertCurrent: () => void,
  run: () => Promise<T>
): Promise<T> {
  const scope = { active: true, assertCurrent };
  try {
    return await authority.run(scope, run);
  } finally {
    scope.active = false;
  }
}

export class TrialDispatchRefused extends Error {}

export function assertTrialDispatchAuthority(): void {
  const scope = authority.getStore();
  if (!scope) return;
  try {
    if (!scope.active) throw new Error();
    scope.assertCurrent();
  } catch {
    throw new TrialDispatchRefused(
      "The coordinated trial no longer has current dispatch authority."
    );
  }
}
