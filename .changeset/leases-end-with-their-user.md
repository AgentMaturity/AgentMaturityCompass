---
"agent-maturity-compass": major
---

A lease issued for a user now ends with that user. AMC reads the signed user list on every use of such a lease and refuses it, at the gateway, the proxy, the Bridge, hooks, tools, the wire and the workspace router, once the user is switched off with `amc user revoke` or the list does not verify. `amc lease verify` says so too. This can stop a released agent whose lease names an owner who left: have another active owner make a new release first. Leases that name no one work as before.
