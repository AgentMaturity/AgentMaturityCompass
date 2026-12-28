---
"agent-maturity-compass": minor
---

- In a folder for regulated work AMC asks before each small change, and **House rules** says so. A yes for a whole chat from before does not count there.
- Before a copy of the folder goes away, AMC compares it once more with the list that you read. It names every file that is only there, also one that you put aside for a commit in another version, and it sees when a file may no longer be started as a program.
- **Tell me when the AI changes my test files** also watches the scripts that a check starts, `package.json` when a check begins with `npm`, and files with capital letters or spaces in their names.
- `amc resource evaluate` asks for a valid signature on every signed file that changed. The command that it names next carries the agent.
- A command that failed and gave no reason counts as failed. The page **Changes** says "No checks ran." when that is so, and speaks only of the checks that came to an end.
- `amc provider add` reads your answers and its signed files once more before it saves. With `--details` it also shows how the gateway will lead there.

**For scripts:** `POST /api/v1/copies/remove` needs `removeMark` from `GET /api/v1/copies/work` when the copy holds work that no commit has. `GET /api/v1/approvals/standing` has `noSmallChanges` with the reason where nobody can allow small changes.
