---
"agent-maturity-compass": minor
---

Truthguard results say what they checked. Each evidence ref of a claim gets a row in `refs` with `resolution` `resolved`, `unresolved` or `not-checked`, and the result has `notChecked` (the refs not checked) and `evidenceSet` (`ledger`, or `none` when no evidence set was given). The fields are added to `v: 1` and are optional for readers; `validateBridgeResponseWithPromptPolicy`, which the package exports, returns them too. Behaviour change: an agent's answer with no evidence refs no longer gets the `OBSERVED` tier from `POST /api/truthguard/validate`; it is `SELF_REPORTED`, because no ref was checked. `OBSERVED` needs at least one resolved ref and no unresolved one. For the answers tested (no refs, a resolved ref, an unresolved ref, an action claim without refs, plain text), the bridge validator returns the same status and block decision under ENFORCE and WARN as before; the bridge records the same fields of the result as before.
