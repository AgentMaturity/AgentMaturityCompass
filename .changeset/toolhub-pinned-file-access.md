---
"agent-maturity-compass": patch
---

On macOS and Linux, ToolHub `fs.write` now writes inside the checked folder and verifies the saved contents before reporting success. Replacing that folder with a link can no longer redirect the write. Windows keeps its existing in-process writer and remains exposed to folder swaps. ToolHub `fs.read` checks the identity of the file it opens before returning its contents.
