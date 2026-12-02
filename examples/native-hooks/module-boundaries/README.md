# module-boundaries: imports across folders

A `PreToolUse` hook that refuses a write to a file under one folder that adds an import from another folder. The forbidden pairs are in the `FORBIDDEN` table at the top of `module-boundaries.cjs`; the shipped pair says files under `src/ui/` may not import from `src/db/`. It reads `import ... from`, `import(...)` and `require(...)`. A relative import is resolved against the file's folder. A bare import is compared as written, so a path alias such as `@/db` or a package name is not resolved. For `apply_patch`, a file moved with `*** Move to:` is judged at its new path.

The refusal names the two folders, the line and the reason from the table, never the import text.

This folder is part of the AMC repository. It is not in the npm package.

## Install

1. Copy `module-boundaries.cjs` to `.amc/hooks/module-boundaries.cjs` in your workspace.
2. Merge the `PreToolUse` entry from `hooks.json` into `.amc/hooks.json` (or use the file as it is if you have none).
3. Run `amc native-extension hooks inspect` and review the handler and the bound file. It prints the trust value.
4. Run `amc native-extension hooks trust --sha256 <value>` with that value. Any later change to the script or to `hooks.json` needs a new trust value.
5. From your workspace, run `amc native-extension hooks test --cases <path to this folder>/cases.json`. The workspace must be one this machine trusts (`amc trust workspace`). Every case should pass. Add your own cases when you change the script.

## Limits

- A hook sees at most 32 KiB of tool input. A larger call is refused unless the handler sets `"acceptTruncatedInput": true`, and then the hook sees no input and cannot check it.
- It sees the call's arguments, not the resulting file: for `fs.edit` the replacement text, for `apply_patch` the added lines. Something assembled across an edit's edge, or split across two writes, is not seen.
- It does not see writes made through the shell (`bash`) or by another program. A Code Mode (`run_code`) program's file calls reach it like direct calls.
- It reads text, not a parse of the code: a match inside a string or a comment counts too.
