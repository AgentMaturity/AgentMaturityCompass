---
"agent-maturity-compass": patch
---

Security fix: the agent's file tools (`fs.write`, `fs.edit` and `apply_patch`) can no longer be tricked, by a folder swapped for a link, into writing, deleting or making a folder outside the workspace. Before, another program that swapped a folder on the file's path for a link at the right moment, after the tool's last check, could send the change to the link's target. Each call now makes its changes through a small helper process that AMC starts for that call: it enters the folder that holds the file one folder at a time, checks that each is the planned folder and not a link, checks again right before each change that the folder and the file are still as planned, and only then writes, renames or removes the file by its bare name inside that folder. A move is still a new file in one folder and a removal in the other, each made this way. If the helper is stopped, crashes, times out or gives an answer AMC cannot read, the call fails and says the file may or may not have changed; it is never retried another way. Each write now takes longer by the time it takes to start the helper (about 85 ms median on the Mac it was measured on, under load).

The file tools no longer write on Windows: they refuse there, because this check has not been verified on Windows. Before this change they wrote there without it.
