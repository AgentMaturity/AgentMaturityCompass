---
"agent-maturity-compass": patch
---

AMC reads an approval, its used mark and a work order only for the agent and the id that the signed record names. A record that names another agent or another id is not valid, not listed as valid and not used. `/api/v1` answers an id that is not an entry of its store with 400 `BAD_INPUT` instead of 500.
