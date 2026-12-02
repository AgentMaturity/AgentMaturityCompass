---
"agent-maturity-compass": patch
---

Re-reading the workspace with the same call (`fs.read`, `ls`, `glob`, `grep`) is no longer refused when what it returned changed since the last time, such as reading a log while waiting. A call that keeps returning the same result is still refused from the third time and ends the turn at the fifth. Every other tool is counted whatever it returns, as before.
