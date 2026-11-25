---
"agent-maturity-compass": minor
---

Recorded replay (`amc session replay-request <id> --run`) now replays spilled tool results through the verified spill reader and request-boundary retries with each retry decision checked, refuses with `composition-differs` when this build cannot reproduce the recorded composition, and refuses traces over named bounds. `--live-model` is not offered: a live model call is not a replay and costs money. See `docs/SESSION_REPLAY.md`.
