---
"agent-maturity-compass": patch
---

Require exact-call approval for unrecognized interpreter arguments, input-fed interpreters, and package launchers. Signed shell command lists can grant these calls only through a matching exact entry. Common local scripts, version queries, workspace Make targets, and simple inline sed and awk filters continue to use ordinary command rules. BusyBox applies the child command’s checks to recognized applets.
