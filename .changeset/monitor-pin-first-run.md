---
"agent-maturity-compass": patch
---

`amc up` now ends with the same monitor-key pin offer as `amc init`: it asks a person at a terminal who typed the vault passphrase in that command, prints the pin step otherwise, and says nothing when the key is already pinned. It offers the pin only when nothing pins the key: a key that is revoked, expired or distrusted (by the trust list or by AMC's built-in distrust list) is named with the reason instead, with no offer and no pin step, here and in the `amc doctor` hint and the refusal of `amc trust pin-monitor` without a terminal. When AMC is already running and the key is not pinned, `amc up` prints the step too.

Every place that reports an unpinned monitor key (the offer, the refusal of `amc trust pin-monitor` without a terminal, the `amc doctor` hint and the console's verification text) now names both routes, `amc trust pin-monitor` at a terminal and `AMC_EXPECTED_MONITOR_FINGERPRINT` for unattended runs, with the fingerprint to compare.

In the console, a task whose check failed only because the monitor key is not pinned now shows "Recorded, not yet verified" in the waiting style with the pin step, instead of "Check failed". Any other failure, alone or beside a missing pin, still shows as failed. Nothing pins the key without a person at a terminal or an expected fingerprint supplied by the operator.
