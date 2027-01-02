---
"agent-maturity-compass": major
---

Use HTTPS for remote Node, telemetry and mobile Bridge URLs. Keep credentials out of the URL. The clients refuse automatic redirects. The mobile fetch adapter strips provider keys and cookies even when legacy options try to forward them. See docs/SDK.md for supported mobile query parameters.
