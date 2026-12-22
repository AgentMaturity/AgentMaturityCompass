---
"agent-maturity-compass": patch
---

When you reopen an existing desktop workspace, AMC checks the record that confirms the first approval policy. If the audit history changes after that record verifies and before the check finishes, AMC reads the settings again once. If verification fails, access stays blocked. This check leaves the policy and its signature unchanged.
