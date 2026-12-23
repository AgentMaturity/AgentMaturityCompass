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

An owner can edit a copy of the current policy. Under `promptPolicy.enforcement`, add `allowedNonChatOperations: [audio]` to review speech alone. The other supported values are `images` and `embeddings`. Apply that file with the policy command above, rebuild the pack and verify it. Issue a new `gateway:inference` lease with a single exact path and model from the [operation table](SDK.md#speech-image-and-embedding-requests). Use a short lifetime. Removing the operation from the signed policy stops later calls made with that grant.

AMC checks the request and records the reply. A successful Bridge reply carries `x-amc-output-validation: unchecked`. Its session contains a `BRIDGE_NON_CHAT_OUTPUT_UNCHECKED` audit record. Review the output before using it. Existing broad gateway credentials have a separate permission model. Review and revoke any broader access the agent no longer needs.

## Versions of the prompt text

A template name in the policy ends in the version of its text. A new workspace gets version 2 (`openai_northstar_v2` and so on). It says one thing more than version 1 (`openai_northstar_v1`): when the request says that an example is made up, the model leaves `evidenceRefs` out of that example and does not invent one. Version 1 asks for evidence references in every answer, so a model could put invented ones into a made-up example.

AMC never changes the text of a version. A workspace whose signed policy names version 1 keeps it, and its packs still verify. To move to version 2:

1. Save the policy that `amc prompt policy print` shows to a file and change every `_northstar_v1` in it to `_northstar_v2`.
2. Run `amc prompt policy apply --file ./policy.yaml --reason "..."`.
3. Rebuild the packs (below). The text of a pack is part of what a person approved, so an approval that is bound to the old pack has to be given again.

## Rotation and Determinism

To update templates/policy safely:

1. Apply signed policy changes.
2. Rebuild prompt packs (`amc prompt pack build --agent <id>` or scheduler run-now).
3. Verify pack signatures/lint.
4. Diff current vs previous (`amc prompt pack diff --agent <id>`).

Prompt text remains deterministic for fixed signed inputs (policy + CGX + canon + bank + bindings).
