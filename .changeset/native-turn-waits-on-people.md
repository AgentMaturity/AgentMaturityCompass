---
"agent-maturity-compass": minor
---

A native turn waiting for a person's approval is no longer killed by the client's two-minute clock (Studio, the TypeScript SDK). The runtime announces the wait with a negotiated `_amc/session/person_wait` notice and repeats it while it lasts; the client stops the turn's clock for the wait, which the approval's own expiry bounds, and stops a runtime that stops confirming with the new `AMCNativeUnresponsiveError` (sdk-api: new export; `AgentSession.personWait` added). An approval that expires says "approval expired with n/m approvals", one withdrawn by a runtime shutdown says so, and Studio shows "Waiting for approval from <who>, expires <time>" with the runtime's lifetime stop when it comes first. A prompt refused by a workspace hook now carries `AMC_PROMPT_HOOK_UNTRUSTED` or `AMC_PROMPT_HOOK_REFUSED` with fixed words and the next step to ACP, SDK and Studio, never a local path.
