---
"agent-maturity-compass": minor
---

`amc shield scan-config` now ends with a section on the rules in the instruction files a native run loads (`AGENTS.md`, `CLAUDE.md`, `AMC.md` and their imports): each security rule is shown as backed by a control in the signed tools policy, advisory, or not checkable, with the control or the tool that can still do it, followed by a summary count. Backed is judged only for a prohibition that names a command after "run" or "execute", or a host as a URL after a verb such as "connect" or "fetch", in a code span; any other security rule is advisory or not checkable. A rule about a path is listed as advisory and is not evaluated in this version, and a run in Code Mode is not covered. The JSON result gains a `ruleCoverage` key; the scan's score, level and `receiptHash` are unchanged. `amc harness show` prints the counts on one line, beside the record and not part of it.
