# Autonomy Budgets

AMC budgets control model requests and tool execution per agent using signed policy and verified usage evidence. AMC's native runtime reserves a request or tool slot before dispatch, including across concurrent SQLite-backed sessions.

## Change a limit in AMC

As an owner, open your picture and choose **House rules**. Press a daily number for questions to an AI, tokens, small changes, or commands and bigger changes. Check the limits first. Choosing a preset saves and signs the whole file immediately. To enter your own number, use **Another number**, then **Save limit**. **Put it back** restores the previous value when offered. Agents with their own limits keep them.

For one agent, open **Budgets** with **Find**. Check the agent name. Edit the fields or open **Edit as JSON**. Review the full file before you choose **Apply budgets**. The page shows limits only. Run `amc budgets status --agent <id>` for usage. After a manual file edit, review it and run `amc budgets sign`.

## The first numbers

A new folder starts with numbers that let a long task through. For one agent they are:

| Limit | A day | A minute |
| --- | --- | --- |
| Questions to an AI | 5,000 | 120 |
| Tokens | 100,000,000 | 10,000,000 |
| Small changes (`WRITE_LOW`) | 1,000 | |
| Commands and bigger changes (`WRITE_HIGH`) | 300 | |
| Calls to the network (`NETWORK_EXTERNAL`) | 200 | |
| Going live (`DEPLOY`), files sent out (`DATA_EXPORT`), identity (`IDENTITY`) | 3, 2, 2 | |
| Security, money | 0 | |

These numbers do not replace a yes. A command that has to wait for a person still waits. When you pay an AI by use, a higher number can cost more. You can lower each number in **House rules**.

A folder from an earlier version has smaller numbers: 500 questions, 5,000,000 tokens, 50 small changes and 5 commands a day, 60 questions and 200,000 tokens a minute. While nobody changed one of them, **House rules** offers an owner **Use the larger numbers**, and `amc budgets init` writes them. When somebody chose a number, or a rule set or a signed plan came with the numbers, AMC offers nothing and leaves the file alone. `amc init --regulated`, rule packs, operating profiles and signed plans keep the smaller numbers.

## Config

File:
- `.amc/budgets.yaml`
- `.amc/budgets.yaml.sig` (auditor-signed)

Unsigned/invalid budgets config is treated as untrusted and restricts execute behavior.

## What Is Enforced

- Per-minute and per-day model request allowances. Native admission refuses the next request when the allowance is reached.
- Per-day tool execution allowances by `ActionClass`. Executed attempts and pending reservations consume slots. Policy-denied calls are reported separately; a tool body that runs and fails still consumes an attempt.
- A lower number of tool executions a day for one agent, when an owner set one ([stricter rules for one agent](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#stricter-rules-for-one-agent)). It also holds for calls that come through hooks, which otherwise do not count.
- Token thresholds checked between model dispatches. A single admitted request can cross a token threshold because its final usage is not yet known.
- Native USD admission when `daily.maxCostUsd` is present: reserve an auditor-attested worst-case request ceiling before dispatch. Measured settled spend plus outstanding reservations must fit the signed daily allowance. This limit holds only as far as the auditor's ceiling contract covering the request; indicative catalog pricing is insufficient.

Budget checks run in:
- Native agent, chat, SDK and ACP sessions (model admission and tool guards)
- Gateway (LLM path/rate/budget)
- ToolHub (execute budget guard: refused before anybody is asked, and checked again in the transaction that records the action)
- Governor decisions (mode downgrades for exceeded budgets)

## Commands

```bash
amc budgets init
amc budgets verify
# After reviewing intentional edits to the existing YAML:
amc budgets sign
amc budgets status --agent <id>
amc budgets reset --agent <id> --day 2026-02-11
```

## Audit Signals

- `BUDGET_EXCEEDED`
- `LEASE_RATE_LIMITED`

`BUDGET_EXCEEDED` lowers the integrity index of a diagnostic run. Neither audit can change a level.

`budgets sign` validates and signs the existing file without rewriting its limits or comments. Missing or invalid policy is refused without replacing an existing signature. Use `--json` for signature metadata. `budgets init` writes the first numbers of a new folder. It writes over numbers that AMC itself wrote, and never over numbers that somebody chose or a file whose signature is not right. Then it says what to do and exits with 1.

`budgets reset` writes an audit record. It does **not** erase recorded usage, restore allowance, settle a pending request, or clear unknown usage. To change an allowance, review the existing YAML, edit it intentionally, then sign it.

## Native USD Request Bounds

New default policies contain token and count limits, with `daily.maxCostUsd: null`. Omit that field or set it to `null` to select that mode explicitly. Existing signed policies with a USD limit retain that limit and require request bounds before native dispatch.

Set `budgets.perAgent.<agent>.nativeUsdBounds` to reviewed request-ceiling records, then run `amc budgets sign`. Each record requires `providerId`, `model`, `encoderId`, `encoderVersion`, the exact HTTPS `endpoint`, `maxRequestBytes`, `maxOutputTokens`, `maxCostUsd`, `source`, and an ISO `expiresAt`. Its monetary amount is an auditor-attested upper bound for the **entire request** within those byte and output limits, including input and cache charges. It is not an estimated average or a per-token price. The thinking of a model counts as output within that limit, so a chat may use every level of thinking. This package does not supply or invent such prices. A record matches one exact `encoderVersion`: when a release moves a route to a new encoder version (for example `openai-chat@4` to `@6`, or `deepseek-chat@1` to `@3`), add a reviewed record for the new version and re-sign, or USD admission refuses the request as unbounded.

Admission matches the actual destination and body digest to the signed request header. It requires one unexpired matching bound and an explicit covered output limit. Supported text encoders are OpenAI Chat, OpenAI Responses and Anthropic Messages. Unmodeled billing parameters, multiple completions, hosted tools and media refuse this budget mode. Text content uses encoder-specific allowlists: Chat accepts `text`, Responses accepts `input_text` and `output_text`, and Anthropic accepts `text` plus `tool_use`/`tool_result` carrying text-only content. Unknown content types and nested keys ending in `_url`, `file` or `source` refuse hard USD admission, even when their value is empty. Function schemas remain data; they still receive the recursive attachment-key check. Unknown historical cost without a reservation also refuses further USD admission. A token uncertainty waiver cannot bypass USD admission.

Reservations are signed and sealed in the existing atomic budget ledger transaction. The audit retains the bound digest, source and expiry. Only a matching successful response with complete provider-reported USD cost releases its ceiling; partial or missing usage retains exposure across midnight. Ordinary native adapters currently report tokens without measured USD, so their completed calls retain the USD reservation. Catalog estimates remain separately labeled and never settle it. Measured spend above an attested ceiling remains visible and prevents further admission; AMC cannot reverse a provider charge or correct an auditor's inaccurate ceiling.

Admission uses integer trillionths of USD, rounding exposure upward and available capacity downward. Status amounts are display values; integer accounting prevents floating-point rounding from creating spend allowance.

## Read the Status Accurately

`budgets status` combines verified native session events with legacy gateway and ToolHub evidence. Numeric token and cost fields are **known subtotals**, not evidence that unreported usage was zero.

| Field | Meaning |
| --- | --- |
| `llmRequests` | Dispatched or reserved requests in the reporting window |
| `llmPreparedRequests` | Prepared request records, which alone cannot tell you whether AMC sent the request |
| `llmTokens`, `llmCostUsd` | Known usage subtotals |
| `unknownLlmTokenRequests`, `unknownLlmCostRequests` | Requests with incomplete token or price coverage |
| `llmTokenUsageComplete`, `llmCostUsageComplete` | Whether the corresponding subtotal covers all counted requests |
| `blockingUnknownLlmTokenRequests` | Unknown token usage that blocks another native dispatch under the default policy |
| `daily.llmPendingRequests`, `daily.toolPending` | Reservations without matching verified settlement |
| `daily.llmReservedCostUsd` | Outstanding USD exposure, including unresolved reservations from earlier days |
| `daily.llmBudgetCostUsd` | Conservative settled daily spend plus outstanding exposure |
| `daily.llmUnreservedCostRequests` | Unknown cost without a USD reservation; blocks hard USD admission |
| `daily.toolDenied` | Calls refused before tool execution |

Daily and minute model fields use their respective windows. The `ok` field reports whether recorded usage has already exceeded a configured threshold. At an exact request or tool cap, `ok` can still be true while the next dispatch is refused: native admission refuses it, and at a tool cap ToolHub does too. Inspect the counters, limits and `nativeAdmissionPolicy` together. `usedUpActionClasses` names the tool classes of which none is left today, counting open reservations.

## Missing Usage and Recovery

The signed per-agent `unknownTokenUsage` setting defaults to `BLOCK` when omitted. It decides what happens when AMC cannot tell what an earlier model request cost. AMC first works out what it can show, so that one failed or cancelled request does not stop the agent:

- **Nothing was sent.** A request refused before the transport, or one whose connection never opened (nothing listening, no such host: `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `EHOSTUNREACH`, `ENETUNREACH`, recorded as `connectFailed` on the request's failure row), counts as a request that used no tokens. The same holds for the gateway: when no attempt to reach the upstream got an answer and every attempt failed before connecting, its `request_error` row carries `connectFailed`. Once the upstream has answered, a later failure is never counted as "nothing sent".
- **The stand-in model.** A request to the built-in stand-in model (`--provider stub`) goes nowhere and costs nothing, so it counts as zero, and unknown usage elsewhere never stops it. The request and token limits still apply to it.
- **A request that was sent but never reported usage** (a Ctrl-C mid-answer, a dropped stream, a timeout) counts at its upper estimate, recorded on its reservation as `tokenCeiling`: the bytes sent, plus a fixed allowance of 4,096 tokens for the provider's own prompt wrapping, plus the request's output limit. In a request to Anthropic, OpenAI or Gemini each picture counts as 4,784 tokens, the highest number that one of them names, in place of its bytes. A PDF counts as its bytes on the way, and as 1.8 million tokens at most (600 pages with 3,000 tokens). A limit in dollars does not cover pictures or PDFs, and AMC refuses them there. AMC's native agent sets an output limit (`--max-tokens`) on every request; AMC reads it from the request body (`max_tokens`, `max_completion_tokens`, `max_output_tokens`, Ollama's `options.num_predict` or Gemini's `generationConfig.maxOutputTokens`), and a request whose body carries none is not bounded. No estimate is taken either when the body asks for more than one answer (`n`, `best_of` or Gemini's `candidateCount` above 1), sets a field AMC does not know, asks for thinking of no stated size, or points at content kept elsewhere (`previous_response_id`, cached content, a file or a web address), because the bytes sent do not bound those. The gateway takes no estimate at all: it forwards the client's own body, and nothing shows that the limit in it is the one the provider enforces, so a gateway request with no usage report blocks. This estimate counts against `maxLlmTokens`, so the token limits stay enforced, and the request is still listed as unknown (`unknownLlmTokenRequests`, `llmTokenUsageComplete: false`).
- **An answer whose length AMC cannot set.** A ChatGPT plan and the Codex program choose the length themselves. When such an answer ends without a usage report, for example because a person pressed Stop, it counts as the bytes sent plus 50,000 tokens, also recorded as `tokenCeiling`. This number is an assumption, not a bound. The request stays listed as unknown. A Gemini that got a level of thinking counts as its usual upper estimate plus 50,000 tokens, because Google does not say here whether the thinking counts toward the longest answer. Each of these reservations carries `tokenCeilingAssumed`.
- **HTTP 401, 403 and 429 refusals** consume request allowance and keep their usage unknown, but do not block.

Only a request that has none of these (no usage report and no output limit to bound it, or an older record written before these rules) is blocking unknown usage (`blockingUnknownLlmTokenRequests`). While one is in the applicable window, the next native model request of that agent is refused with `AMC_NATIVE_BUDGET_REFUSED`, the refusal says so in plain words and names the command below, and `amc budgets status --agent <agent>` reports `"ok": false` with the same reason and a `next` list (it also prints both to stderr and exits 1). A pending reservation (the process stopped before it recorded an outcome) is treated the same way: counted at its upper estimate when it has one.

To continue:

- Unknown usage counts only in its local budget day and minute windows, so the block clears when the local day ends.
- To continue now, check what the earlier requests did, then run `amc budgets reset --agent <agent> --accept-unknown`. It first checks that `.amc/budgets.yaml` still matches its signature and refuses if not (run `amc budgets verify`, review the file, and `amc budgets sign` it if the change was meant); it changes nothing else in the file. It signs `acceptUnknownUsageBefore` (the current time) into the agent's entry in `.amc/budgets.yaml`, through the same vault-held key as `amc budgets sign`, so only someone who can sign budgets can do it. Requests recorded before that time no longer block; limits are unchanged, the requests stay listed as unknown, and a later request with unknown usage blocks again.
- `amc budgets reset --day <yyyy-mm-dd>` only records a reset; it does not restore allowance.

A refusal for a real limit (requests or tokens per day or per minute) names the limit, how much is used and when it ends, and how to change the limit on purpose (edit `budgets.perAgent.<agent>` and run `amc budgets sign`). Waiting for the period to end is the other way on.

An agent that AMC runs itself does this waiting for the limits of one minute. When admission refuses a request only for the last minute, AMC works out when the next request fits, records a signed `loop/retry` row with the wait, sleeps, and asks admission again, at most 10 times for one request. Admission keeps the last word. A stop ends the wait at once. The limits of a day, a request of unknown size, and a limit of zero still end the answer.

A person can also set an own limit for a month (setting `limit.month-usd`, in dollars). It is a wish and no signed rule: it never lifts a limit of this file. AMC adds up the catalog prices in the signed requests since the first day of the month, by the calendar of the computer, for the chats of that person in this workspace. A chat of the page belongs to the account that started it, and one of the terminal to the owner of the computer. A chat takes no message once the month is used up, and an answer stops after the step that passes what was left when its program started. Several chats at once can pass the limit by their last answers. An answer that was stopped, and a request that failed, report no usage: they count by an estimate on the high side, and the sum then says "about". A picture from OpenAI counts too: it is made only when its price fits into what is left, and one that OpenAI may charge for without an answer counts with the price that stood in the box. Chats with an AI on this computer or in a plan are not counted and go on. Work without a person and `amc acp` in an editor are not held by it.

`nearest: { what, percent }` in the budget status names the fullest limit of the day. A number that AMC cannot count is left out and is not shown as zero.

An operator can explicitly set `budgets.perAgent.<agent>.unknownTokenUsage` to `ALLOW_WITH_WARNING` and sign the reviewed policy to allow further dispatch with incomplete usage. Request allowances still apply, uncertainty remains visible in status, and this setting does not provide a hard token or cost cap. `nativeAdmissionPolicy` reports the effective choice alongside the token and cost threshold semantics.

Native reservations and their settlement are bound to the session and call identity in verified evidence. Invalid signatures, broken event chains or inconsistent reservation settlement cannot be used as trusted usage. Preserve the ledger and its trusted verification checkpoint when investigating a blocked session.
