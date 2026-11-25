---
"agent-maturity-compass": minor
---

Live text from the native loop (`--stream`, stream-json `text_delta`, and the reply chat shows while it streams) is now shown only after a signed record commits to it (HP-27). Before each flush, AMC writes a `LIVE_TEXT_COMMITTED` audit row with the byte count and SHA-256 of the provider text received so far for each text block. A flush happens at the first text, at the end of each text block and of the reply, and otherwise after 2,048 bytes or 500 ms. When the request settles, one `LIVE_TEXT_SETTLED` row compares the commitment with the recorded reply and says `complete`, `prefix` (a cut-off stream) or `mismatch`. `amc agent-loop verify` checks these rows where they exist. Sessions recorded before this change have none and verify as before. The bytes sent to providers and the recorded reply do not change, and the isolated sampling and evaluator sessions still have no live channel.
