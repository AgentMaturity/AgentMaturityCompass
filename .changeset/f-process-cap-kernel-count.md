---
"agent-maturity-compass": patch
---

Upgrade note: the macOS native shell's process cap (`nativeSandbox.maxProcesses`) is now measured from the kernel. `ps` lists processes started under a persona (app extensions) that macOS does not charge to RLIMIT_NPROC; on macOS 27.2.1 that made the cap about 27 processes looser than signed, so an allowance of 16 let about 43 children start. Before each capped call AMC now finds the kernel's charged count with a short fork search (about 30 ms) and sets the cap from it. If the kernel stops no fork at any limit, the shell refuses with "The kernel did not enforce RLIMIT_NPROC on this OS" and runs nothing, instead of recording a cap that does not hold. A root shell skips the measurement and its record still says no cap applies. The native shell applies no file-size, open-file, CPU-time or memory limit; docs/SANDBOX.md lists what this macOS enforces.
