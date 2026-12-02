---
"agent-maturity-compass": patch
---

ToolHub's `process.spawn` and `git.*` now stop a command after 120 seconds and no longer hand AMC's secrets, or the provider key variables AMC knows by name (each provider template's default key variable among them, plus quick setup's Gemini key `GOOGLE_AI_KEY` and the "Other" upstream's default `OTHER_API_KEY`), to the command or to repository hooks. `process.spawn` gets only the shell's small allow-listed environment, so pass any proxy or tool setting a binary needs in the call's `env`.
