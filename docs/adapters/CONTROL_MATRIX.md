# Installed agent control checks

Use the `control-matrix` artifact from the **Installed agent control checks** workflow for the revision you run.
Each row records the agent, exact version, operating system, runner, mode, UTC date, revision and observed latency.
A missing row leaves that combination unverified. The workflow checks installed agents against a loopback model.
It does not verify a vendor account or a live model.

Run `pnpm exec tsx scripts/control-matrix.ts jobs` to list scheduled combinations. This lists planned checks only.
Each job runs the agent's conformance suite, including an allowed read, denied effects, receipt verification and a stopped bridge.
The report requires every scheduled combination to pass on both Linux and macOS.
Check seven successive scheduled runs before treating the nightly requirement as met.

Run `amc doctor` to check version support. Control mode refuses unqualified releases and lists the qualified ones.
Observe mode records calls without stopping them. Unmanaged actions remain outside AMC's control.
