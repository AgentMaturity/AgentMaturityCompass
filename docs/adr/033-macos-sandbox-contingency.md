# ADR 033. Refuse native shell calls when macOS confinement fails

Proposed for review on 13 December 2026. This records the behavior implemented
in the local native shell described in [ADR 008](008-native-shell-containment.md).

## Decision

Keep the local shell closed by default if AMC cannot use Seatbelt. A container
needs its own reviewed runtime, pinned image and access policy. Switching to one
automatically would change the execution environment without the operator
choosing it.

| When the problem appears | What the operator can expect |
|---|---|
| The prerequisite check fails at startup | AMC explains why and omits `bash`. Other permitted tools remain available. |
| Seatbelt becomes unavailable after startup | The local runner refuses the call. The confinement record reports the failure, no enforcement and no command exit code. The tool pipeline reports `TOOL_OUTCOME_UNKNOWN` for the started action and does not retry it on the host. |
| The launcher fails or cannot confirm the profile | AMC reports a failed call without claiming successful confinement. It does not switch to a different runner. |

The existing explicit macOS opt-in can permit an unconfined shell when Seatbelt
is unavailable at startup and policy allows it. A workspace file cannot opt in.
Once a session selects confinement, the opt-in cannot act as a retry mechanism.
A separately configured remote runner remains a distinct policy choice.

## How to check

The startup decision lives in `src/sandbox/nativeShellGate.ts`. Each local call
passes through `src/sandbox/nativeSandboxBinding.ts` and the Seatbelt backend in
`src/sandbox/seatbeltNativeShell.ts`.

```sh
pnpm exec vitest run tests/nativeShellPlatformGate.test.ts tests/nativeShellComposition.test.ts tests/sandbox/seatbeltNativeShellAdmission.test.ts
```

The tests simulate an unavailable launcher and a missing profile confirmation.
They check the refusal and the evidence AMC reports. Qualify any replacement
on the target OS before recommending it for native shell use.
