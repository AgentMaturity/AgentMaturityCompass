# Prompt Policy

Prompt policy is a signed workspace governance file:

- `.amc/prompt/policy.yaml`
- `.amc/prompt/policy.yaml.sig`

It controls how Northstar prompt packs are built and enforced.

## Key Sections

- `enforcement`
  - `mode`: `OFF | ENFORCE`
  - system prompt strip/override handling
  - fail-closed requirements for signature/lint validity
- `templates`
  - default/by-agent-type/provider template selection
- `truth`
  - Truthguard integration mode (`WARN | ENFORCE`)
  - strong-claim regexes and evidence-ref requirements
  - structured output contract controls
- `recurrence`
  - refresh cadence and event triggers for prompt pack rebuilds
- `privacy`
  - controls for target/score inclusion, model/tool name exposure, redaction behavior

## Safe Defaults

Default policy is conservative:
- enforcement enabled
- user system messages stripped
- override patterns detected
- lint fail closes Bridge requests
- Truthguard enabled in warning mode by default for gradual rollout

## Commands

```bash
amc prompt init
amc prompt verify
amc prompt policy print
amc prompt policy apply --file ./policy.yaml --reason "..."
```

## Allow one operation without a chat prompt

Speech, images and text embeddings cannot carry the system message AMC uses for chat. They start disabled. Leave them disabled if your workflow requires a validated text answer. The Bridge refuses these requests when Truthguard must enforce text output checks. The gateway requires fresh Bridge approval for each request under this grant. Run both in the same Studio process.

An owner can edit a copy of the current policy. Under `promptPolicy.enforcement`, add `allowedNonChatOperations: [audio]` to review speech alone. The other supported values are `images` and `embeddings`. Apply that file with the policy command above, rebuild the pack and verify it. Issue a new `gateway:inference` lease with a single exact path and model from the [operation table](../sdk/python/BRIDGE.md#speech-images-and-embeddings). Use a short lifetime. Removing the operation from the signed policy stops later calls made with that grant.

AMC checks the request and records the reply. A successful Bridge reply carries `x-amc-output-validation: unchecked`. Its session contains a `BRIDGE_NON_CHAT_OUTPUT_UNCHECKED` audit record. Review the output before using it. Existing broad gateway credentials have a separate permission model. Review and revoke any broader access the agent no longer needs.

## Rotation and Determinism

To update templates/policy safely:

1. Apply signed policy changes.
2. Rebuild prompt packs (`amc prompt pack build --agent <id>` or scheduler run-now).
3. Verify pack signatures/lint.
4. Diff current vs previous (`amc prompt pack diff --agent <id>`).

Prompt text remains deterministic for fixed signed inputs (policy + CGX + canon + bank + bindings).
