---
"agent-maturity-compass": minor
---

Behind the host router, a workspace Studio no longer serves the identity configuration routes (every path under `/api/v1/identity`) or the adapter run route (`POST /api/v1/adapters/run`). It answers 404 to every caller, whatever their role, before reading the request body, as it already does for the CLI bridge. These routes act on the host (its folder, its signed sign-in configuration, a program run as its operating-system user), and a workspace role is scoped to one workspace.

This is a breaking change for a caller that used these routes through a host router. On the host, use `amc identity init`, `amc identity verify`, `amc identity provider add`, `amc identity mapping add`, `amc scim token create`, `amc sso configure --host-dir <path>` and `amc adapters run` instead. A single-workspace Studio keeps the routes unchanged.
