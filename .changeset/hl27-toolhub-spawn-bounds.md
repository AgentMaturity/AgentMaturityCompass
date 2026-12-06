---
"agent-maturity-compass": patch
---

ToolHub's `process.spawn` and `git.*` now stop a command after 120 seconds and no longer hand AMC's secrets, or the provider key variables AMC knows by name (each provider template's default key variable among them, plus quick setup's Gemini key `GOOGLE_AI_KEY` and the "Other" upstream's default `OTHER_API_KEY`), to the command or to repository hooks. `process.spawn` gets only the shell's small allow-listed environment, so pass any proxy or tool setting a binary needs in the call's `env`. A non-interactive `GIT_ASKPASS` token script no longer supplies credentials to `git.push`; use a git credential helper.

The same list decides which names a signed `.amc/hosts.yaml` may not set for a delegate, so `BEDROCK_API_KEY`, `VERTEX_API_KEY`, `LOCAL_OPENAI_API_KEY`, `CUSTOM_API_KEY`, `GOOGLE_AI_KEY` and `OTHER_API_KEY` are now refused there: a hosts file that sets one no longer loads, every delegate in it is refused with ".amc/hosts.yaml is not valid: ... env may not set AMC_* variables or provider API keys", and `amc acp sign-hosts` refuses to sign it until the name is removed.
