---
"agent-maturity-compass": minor
---

When a command ends, the chat says in words what that means. For a search it can say "it found nothing", and for two compared files "it found a difference". Such a step counts as done, on the page and in the terminal. For a command that failed without a word it says "it gave no output". The record keeps the number of each end.

The helpers of a chat can search the web with the company that the owner chose for it. The question names the helper and the words, and a yes counts for this one search. A helper that may only read does not search. The tokens and the cost that a chat shows are its own, and the terminal says so when it had helpers. `amc usage` counts its helpers too.

**Tell me when the AI changes my test files** also watches the files and folders that the commands of your checks name and run. With the check `sh check.sh`, AMC tells you when the AI changed `check.sh`. In Pro, **Which files** says where each name comes from. It also shows the checks whose files AMC cannot tell, such as `npm test`.

AMC runs four chats at a time. When another chat needs the place of a quiet one, the page names the command that stopped with it. What a command in the background printed stays readable while its chat rests, until your next message.

On a busy computer, the list of your helper chats can take long. The page then asks once more before it says that AMC could not read them.

The result of a command in `GET /api/v1/native-tasks/{taskId}` can have `ended`, and `GET /api/v1/native-tasks/{taskId}/background` can have `gaveWay`. `GET /api/v1/changes` and `GET /api/v1/changes/git` have `hasChecks`. The checks in `GET /api/v1/policy/ai-rules` have `compared`.
