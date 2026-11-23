/**
 * HP-22 test seam, kept free of src imports so a `vi.mock` factory can load it without a cycle: the organisation folder
 * a test points the loader at, which owners count as root (root and this test's own uid), and paths the test marks as
 * writable by this process. See tests/helpers/managedLayer.ts.
 */
export const layer = { dir: null as string | null, writable: new Set<string>(), foreignUid: false };

export function mockedManagedPaths() {
  return {
    get MANAGED_DIR() { return layer.dir; },
    trustedOwner: (uid: number) => uid === 0 || (!layer.foreignUid && uid === process.getuid!()),
    writableByThisProcess: (path: string) => layer.writable.has(path)
  };
}
