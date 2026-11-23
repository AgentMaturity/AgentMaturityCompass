---
"agent-maturity-compass": minor
---

Organisation floor (HP-22). An administrator can install a signed policy in a root-owned system folder
(`/Library/Application Support/AMC/managed/` on macOS, `/etc/amc/managed/` on Linux; none on Windows) that every
workspace on the machine must stay inside. It can only refuse: tools denied or allowed by their built-in identity,
action classes that may not run for real, classes that need a person's approval (an execution ticket or
`--approval-exception` does not count), the models and provider addresses requests may go to, no network for the
native shell, no unconfined shell, no unsigned sessions, and person-only folder consent. It applies to the native
agent on every surface, ToolHub, hook control and model requests (fallback routes the floor does not list are passed
over), and foreign sub-agents are not started under it. A floor that is installed but cannot be trusted stops every
action while reading commands keep working. Each effective-policy receipt records the floor the session claimed, and
`amc agent-loop verify` prints it. New commands: `amc managed show`, `amc managed verify`, `amc managed sign`. With no
floor installed nothing changes. See docs/MANAGED_POLICY.md.

freeze-exception: SH-TRUST — amc managed show, verify and sign, the read, check and sign commands for the organisation floor built under HP-22 of the harness-papers plan; there is no install command
