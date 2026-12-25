---
"agent-maturity-compass": major
---

Value snapshots, reports, contracts and cached passports refuse a scope ID that could point outside its folder or into a different scope. Each node or agent ID must name a single entry. A path separator, `.` or `..` can prevent an existing configuration from working. Studio reports invalid scope input as `BAD_INPUT` with HTTP 400.

Review the IDs in your organization settings before upgrading. Keep the original signed records. Choose a distinct simple ID for any rejected scope and update its references through AMC.
