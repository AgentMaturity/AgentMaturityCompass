---
"agent-maturity-compass": major
---

Evidence requests now bind the approved controls to a signed map. Fulfillment saves a version 2 `.amcaudit` file with only the selected results and references. Use `amc audit request fulfill` for a request. Full reports remain version 1. Their external sharing workflow requires a named owner session. Both workflows record approval use before writing files to prevent duplicate saves. Studio saves new files inside its workspace and holds working copies that fail verification.
