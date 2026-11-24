---
"agent-maturity-compass": patch
---

Require exact-call approval for unrecognized interpreter arguments, input-fed interpreters, and package launchers. Signed shell command lists can grant these calls only through a matching exact entry. Common local scripts, version queries, workspace Make targets, and simple inline sed and awk filters continue to use ordinary command rules. BusyBox applies the child command’s checks to recognized applets. Git calls that run a program or change configuration that names one, package-manager config overrides and package installs by name, and variables supplied to languages, tools and shells (or code-loading variables such as `NODE_OPTIONS`, `PATH` or `LD_PRELOAD` for any program) also need exact-call approval.
