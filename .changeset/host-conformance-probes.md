---
"agent-maturity-compass": patch
---

Extend the conformance runner with host probes for live turns, tool calls, partial output, interruption, model
overrides and policy denials. Results identify the host, version and any named test double. They count passes,
failures, unobservable behaviour and scenarios that did not run separately. Existing conformance result files still
parse. Test-double runs use scripted inputs and carry the synthetic example label.
