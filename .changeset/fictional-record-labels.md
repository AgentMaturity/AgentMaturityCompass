---
"agent-maturity-compass": patch
---

Studio warns when a model’s fictional draft appears to contain an AMC evidence ID. It withholds acceptance, shortcuts and review invitations for that reply and keeps paired drafts separate. Both examples in every Industry Pack now suggest adding `evh:` to Must avoid. If you choose that rule, a reply containing `evh:` fails the signed wording check. Seven Industry Pack tasks have clearer instructions. Saved tasks retain the words the owner reviewed.

The warning checks wording only. The owner can still read the reply and export the signed record of an eligible run. An empty `evidenceRefs` list and `"hasEvidenceRefs": false` alone trigger no warning. Studio checks for later list entries even when the first is empty or says “none”. It still checks the rest of the reply for `evh:` and other reference fields. The warning stays separate from the signed text checks and the offline record.
