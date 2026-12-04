# Read a dataset revision, an assignment and a release decision

Studio serves versioned JSON responses under `/api/v1/decision-reads/`. The TypeScript SDK exports `createDecisionReader`. A Node client supplies its tracked human Studio session cookie. A same-origin browser uses its existing session. The client accepts HTTPS or loopback HTTP and rejects redirects.

| Operation | Authorized reader | Result |
| --- | --- | --- |
| `GET dataset-revision?dataset=NAME&revision=DIGEST` | Workspace owner | Dataset name, revision, parent, content and example digests, optional import digest, and count. Omit the revision to read the current head. Historical reads verify the revision belongs to this dataset. |
| `GET annotations?after=CASE_ID` | Signed-in assignee | Up to 25 pending assignments for the caller, their rubric digests, expiry and revision sequence. Start without a cursor. Follow `next` through empty pages. `unavailable` counts assignment references that could not be verified. |
| `GET annotation?case=CASE_ID` | Current assigned reviewer | Pending or submitted status, case ID, sequence, pinned rubric digest and expiry. Recused and expired assignments are unavailable. |
| `POST packet` | Workspace owner | Verified historical gate status and decision, packet and report digests, and aggregate paired comparison. Send the signed decision packet as the JSON body. |

A dataset read verifies at most 32 contained files totaling 4 MiB. A history or dataset over that budget returns 503. The local dataset CLI can read larger histories. The dataset store uses workspace-wide names. Only owners can resolve those names through this interface. The response omits case texts, example IDs and expected answers. Assignment readback omits the prompt, reviewer identity, peer judgments and reference values. The separately authenticated Studio form presents the question to the assigned person.

A packet is limited to 32 MiB. Studio verifies both seals with the workspace’s current artifact signing key and recomputes the recorded decision. The response includes paired and excluded case counts, candidate-unavailable count, success-rate difference, value-point difference, units and interval endpoints. Missing measurements are `null`. These numbers describe the signed historical comparison. A gate read does not promote a candidate, change rollout state or contact a provider. For rotated or distinct historical keys, use the portable verifier with independently retained public keys.

```ts
const reader = createDecisionReader({ baseUrl: studioUrl, sessionCookie });
const revision = await reader.datasetRevision(datasetName, revisionDigest);
const page = await reader.annotations();
const assignment = page.items[0] && await reader.annotation(page.items[0].id);
const gate = await reader.verifyPacket(JSON.parse(packetFileContents));
```

Use `amc experiment packet verify` with independently trusted public keys to compare its status and packet digest to the SDK read. Packet POST requires JSON, a matching configured Origin, native intent and the signed session's native CSRF proof. The SDK obtains the proof from Studio's authenticated options endpoint. A revoked login is refused throughout. Invalid selectors return 400, denied access 403, missing resources 404, oversize packets 413, unsupported input media 415, and a failed packet verification 422. If stored evidence cannot be verified, Studio returns 503.

See [the scoped trace read API](PROJECT_TRACE_ACCESS.md) and [the reviewed evidence workflow](REVIEWED_TRACE_DECISIONS.md).
