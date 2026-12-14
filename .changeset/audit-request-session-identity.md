---
"agent-maturity-compass": major
---

`amc audit request create` and `amc audit request approve` now take their user from a signed-in session. This is a breaking change for unauthenticated use: both commands refuse to run without `--session-token-file <file>` (written by `amc approvals login`), and nothing is written when they refuse.

- `create` records the signed-in user as the requester and requires the AUDITOR role, as the Studio route does. `--requester` is optional and, when given, must name the signed-in user (id or username). Because the requester is the person who really filed the request, the rule that a requester never approves their own request now applies to that person.
- `approve` records the signed-in OWNER's decision as an authenticated approval, as the Studio route does. `--actor` is no longer required and, when given, must name the signed-in user. The requester is refused before any approval is raised. The command now obeys owner mode like the other audit commands.
- A fulfilled evidence request lists only the approvals the quorum counted. An approval that did not count toward release, such as a simulate-mode approval, is no longer named in the signed request.
