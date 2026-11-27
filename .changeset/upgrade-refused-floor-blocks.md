---
"agent-maturity-compass": major
---

Breaking: an organisation floor that is installed but cannot be trusted or read (refused) now also blocks checked egress, the runtime firewall, the gateway, Action Policy decisions, retention runs and new approval requests. Each refusal reads "managed-floor: the organisation floor installed on this machine cannot be used (<reason>). Nothing that acts runs until an administrator fixes it; amc managed show explains." A floor with `models.allow` now also refuses gateway requests it does not list: "managed-floor: models.allow does not list <provider>/<model> at <origin> (<policyId> #<sequence>)", or, for a request that names no model, "managed-floor: models.allow is set (<policyId> #<sequence>), and this request names no model, so it is not sent".
