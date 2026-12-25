---
"agent-maturity-compass": patch
---

`amc fleet health`, `amc fleet status`, `amc fleet overview` and the fleet report say "not measured" while no agent has a score. The transparency report says the same about an agent whose run accepted no evidence. Before, both showed zeros.

`amc quickstart` leaves a `.amc/gateway.yaml` with your own settings as it is and says so. Studio answers a request whose body is only `null` with 400 and a reason.
