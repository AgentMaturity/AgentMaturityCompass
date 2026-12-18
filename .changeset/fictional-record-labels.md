---
"agent-maturity-compass": patch
---

Warn when a model’s fictional draft contains what looks like an AMC evidence ID. The check reads wording only. Studio withholds acceptance and review invitations for that reply and keeps paired drafts separate. Four Industry Pack tasks were reworded. Saved tasks keep their earlier wording.

The reply and its signed record stay available. An `evidenceRefs` field is not flagged when it is empty or holds one of null, none, n/a or unknown, and text after such a word is not read as its value. A value that starts any other way is flagged, even one that says in other words that no reference was given. The review and combine routes answer 409 for a flagged reply.
