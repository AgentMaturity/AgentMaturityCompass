---
"agent-maturity-compass": patch
---

In host mode, a request to one workspace that carries an agent lease naming another workspace is still refused with the same answer. The requested workspace's ledger now records the attempt only when the lease verifies under the workspace it names. A lease that does not verify there adds nothing to any ledger and is noted in the router's log at a bounded rate. This includes a lease that is expired, revoked, refused by its workspace's plan profile or issued by a workspace that is no longer active: such a lease no longer leaves a row in the requested workspace's ledger, so the audit binder's count of workspace override attempts now counts only attempts that carried a lease that verifies.
