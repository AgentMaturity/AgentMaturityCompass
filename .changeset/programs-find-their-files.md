---
"agent-maturity-compass": patch
---

- On Linux, a tool program or another AI program that is a script now finds the files and packages beside it. AMC checks the script before the start and looks at it again when the program gives its first answer; a program whose script was replaced in between is stopped.
- `amc tools list --schemas` lists the tool that reads one more folder.
- An answer that is cut off inside a tool call is tried again at most twice in a row. Then the question ends, and you can choose "Go on".
- `amc vault dsar list` also works in a folder without a record, and says so.
- `/help` in the chat shows the commands for every day. `/help all` shows every command.
- Find and Settings use the names that stand on the pages: Passes, Keys for signing, Case file, People and roles, What a new version changes.
