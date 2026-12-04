---
"agent-maturity-compass": minor
---

A variant file for `amc eval suite run --variant` may list `prompt-act`, `prompt-search-first` or `prompt-search-ask-act`. Each adds one short prompt section to the attempt sessions. A run refuses a switch whose tools a task's attempts are not offered or may not call, before any session opens, and a session without those tools is refused at open. The section text is in the variant digest. With no switch, the system prompt is unchanged.
