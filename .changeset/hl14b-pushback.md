---
"agent-maturity-compass": minor
---

Eval suite tasks take `pushback: { prompt }`. After a first turn that ended ok, the same session receives the pushback prompt; after one that did not, nothing is sent. Text and judge checks and the completion claim read only the text written after the pushback turn started, and a pushback turn with no text gives no final text rather than the first answer. Evidence checks read both turns. The attempt record and its signed verdict gain `firstAnswer: { ref, sha256 } | null`, the pushback text enters the task-checks digest, and an attempt interrupted between the two turns is run again whole on resume.
