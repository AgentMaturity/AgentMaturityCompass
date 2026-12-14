---
"agent-maturity-compass": patch
---

A ToolHub request whose working folder (`cwd`) is present but is not a string is now refused with the reason "working directory must be a string". Before, the folder check was skipped for such a value, and ToolHub then turned it into text, so a git or process call could run in a folder outside the workspace. A missing, null or empty working folder still means the workspace, and a string working folder is checked as before. ToolHub also no longer converts a value that is not a string into a working folder.
