---
"agent-maturity-compass": minor
---

A chat can work in a copy of the folder. Your own files stay as they are, and two chats can work side by side.

- **On the page Chat**, open **What it may use** and choose **A copy of the folder**. AMC makes a linked Git copy on a branch of its own, for example `amc/new-prices`, or the chat goes on in a copy that is there. The line under the message box says where the AI works.
- **In the terminal chat**, `/worktree` does the same, and `/worktree new-prices` takes a name of yours.
- **Take the changes over…** on the page **What changed**, or `/worktree take`, brings them into your folder as open changes: exactly the files that you read, as they were then. What you staged with Git in the copy stays as it is. When your folder changed in the same places, nothing changes and AMC names the files.
- **Commit these files…**, or `/commit`, keeps them on the branch of the copy.
- **Remove the copy…**, or `/worktree remove`, works when a commit holds every change, or when you took it over into your folder. The branch stays.

In a copy the AI reads, searches and changes files, and it asks you as usual. It runs no commands, tool programs or helpers there. See `docs/WORK_IN_A_FOLDER.md`.

**For scripts:** `amc agent-loop run --copy <name>` works in a copy that is there. `/api/v1/copies` lists the copies of a folder, makes one, takes its changes over and removes it. A chat in the API has the optional field `folderCopy`.

sdk-api: `AgentSessionInit` and `AgentToolsetOptions` gain the optional field `folderCopy`: the name of the copy of the folder that the chat works in.
