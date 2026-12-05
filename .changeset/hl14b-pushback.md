---
"agent-maturity-compass": minor
---

Eval suite tasks take `pushback: { prompt }`. After a first turn that ended ok, the same session receives the pushback prompt; after one that did not, nothing is sent. When the pushback turn ends ok with no text, or only blank text, every check of the final text fails with reason `no-text-after-pushback` and the attempt counts as a fail. Evidence checks read both turns. The attempt record and its signed verdict gain `firstAnswer: { ref, sha256 } | null`, the pushback text enters the task-checks digest, and an attempt interrupted between the two turns is run again whole on resume.
