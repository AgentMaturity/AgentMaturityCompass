---
"agent-maturity-compass": patch
---

A delegate's reply (in-process or `--delegate-provider`, from `delegate`, `delegate_continue` and each node's answer in a `workflow` result) now reaches the parent model inside AMC's fence, with lines that read like instructions to a model flagged: fenced and scanned as ACP delegate replies are. ACP replies are also redacted for secrets; these replies are not.
