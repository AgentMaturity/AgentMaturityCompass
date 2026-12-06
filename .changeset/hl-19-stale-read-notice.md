---
"agent-maturity-compass": patch
---

After `fs.write` overwrites a file, or `fs.edit` or `apply_patch` changes one in place, the tool result now ends with a line telling the model that what it read of that file earlier is stale, with the file's new sha256.
