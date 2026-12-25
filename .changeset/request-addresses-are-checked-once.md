---
"agent-maturity-compass": patch
---

Studio looks at the address of every request once, before a route reads an id from it. When a piece of the address is a way through folders, or cannot be decoded, the answer is 400 `BAD_INPUT` with "That id is not valid. Use the id of an item in this workspace." Names with a slash inside, such as a model called `models/...`, work as before.
