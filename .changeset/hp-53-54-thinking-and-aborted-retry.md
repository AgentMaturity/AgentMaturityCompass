---
"agent-maturity-compass": minor
---

Claude thinking blocks are now recorded with their signature (or a redacted block's data) and sent back unchanged within a tool-use turn by a new request encoder, `anthropic-messages@6` (`@7` with cache retention); earlier turns' thinking is omitted (HP-53). A reply cut off by a failed request is no longer sent as history when the loop asks that request again; it stays in the signed record and `amc session show` labels it as cut off (HP-54). Both changes are versioned as history rule 2, recorded in each request header, so sessions recorded before them keep their old behaviour and still re-derive byte for byte. Anthropic thinking is no longer limited to `--tools none` runs or refused in chat. Behaviour with always-on thinking models and tools is not verified against the live API. Implemented without tests.
