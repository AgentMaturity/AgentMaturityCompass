---
"agent-maturity-compass": minor
---

Eval suite tasks take `referenceSolution: { dir, finalText? }` and `expectedDurationMs`, and a suite's defaults take `context: workspace | none`. The reference folder is snapshotted with the suite, is refused when it overlaps a fixture folder or holds a special file such as a named pipe, and is never copied into an attempt folder. `expectedDurationMs` is printed beside the task's median attempt time as information and never changes a verdict or a score. With `context: none`, attempts are not sent the workspace's instruction files, and the setting enters the variant digest and the run key. A suite without these fields runs as before.
