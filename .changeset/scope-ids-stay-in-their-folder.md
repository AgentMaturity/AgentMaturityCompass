---
"agent-maturity-compass": patch
---

A scope id given to the value snapshot, value report, value contract and passport cache routes and commands must now name a folder or file inside its own store. In the value snapshots and reports, a node or agent id must name one folder directly inside the folder of its own type, exactly as written, so it can neither leave the value store, name or alias another scope's folder, nor nest inside it; an id that holds a path separator, or a path piece of one or two dots, is refused there. An agent's value contract must stay inside the agent contracts folder. A passport cache id must name a file directly inside the passport cache folder, so an id that holds a path separator is refused there. Anything else is refused before the id is used to read or write a file, and AMC Studio answers 400 with the code `BAD_INPUT` instead of a server error. Honest workspace, node and agent ids resolve to the same files as before.
