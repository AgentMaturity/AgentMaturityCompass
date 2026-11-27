---
"agent-maturity-compass": major
---

Breaking: verification exits 3 with `ok: false`, not 0, for evidence that is not clean but is explained. Scripts that test for exit 0 from `amc verify`, `amc verify all`, `amc evidence verify`, `amc session verify` or `amc agent-loop verify` must handle 3. Each status and the flag that accepts it: `verified-with-quarantine` (`--accept-quarantined`, plus `--accept-unanchored-quarantine` when rollback cannot be checked on this machine); `verified-with-erasure` (`--accept-erasure`, `agent-loop verify` only); `restored-after-erasure` (no flag: always 3); `seal-check-unavailable` (only with `--require-seal-check`; no flag accepts it); `head-anchor-unavailable` (only with `--require-head-anchor`; no flag accepts it); `head-anchor-identity-changed` (whatever the flags, until `amc session accept-head`); `esign-required-missing` (`amc verify all` and `amc evidence verify` when a required electronic signature is missing; no flag accepts it).

An accepted quarantine or erasure exits 0 but the JSON keeps `ok: false` and the status, so the explanation stays visible.
