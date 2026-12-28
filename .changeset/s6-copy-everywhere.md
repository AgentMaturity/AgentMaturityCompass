---
"agent-maturity-compass": minor
---

A chat in a copy of the folder works more like any other chat.

- **Small changes without a question** count in a copy too. Press **Yes, and all small changes in this chat**, or type `/mode small` in the terminal chat. Files that hold rules or start programs still ask each time. With a second account, the terminal chat offers it in a copy only after an owner allowed it in **House rules**.
- **Remove the copy…** needs no commit when your folder has the changes already. **Take the changes over…** brings them there. A file that your folder holds with the same words counts too.
- The question in the chat, **Approvals** and the terminal name the copy, for example "plan.txt, in the copy new-prices". `@` lists the files of the copy. In the terminal chat, `/diff`, `/rewind` and `/receipt` name them as the project does.
- When a copy is gone, the message box of its chat says so, and so does the terminal chat when you open it. You can still read the chat.
- On the page, a set-up that works with files also works in a copy. Choose the two in any order.
- In a folder without Git, AMC says how to begin: type `git init`, then make a first commit.

A new chat keeps the folder or the copy that you chose, also when an owner signs a rule for the folder meanwhile. A note above the message box says that the new rules count.

**New chat from here**, **Pause this chat** and **Close for good** count for the chat in front of you, also when another window changed it meanwhile. When the step is not possible any more, a note says so.

**For scripts:** `GET /api/v1/copies/work` has the new lists `taken` and `since`. `GET /api/v1/native-tasks/files` takes `copy=<name>` and lists the files of that copy. The view of a chat has `copyGone: true` when its copy is gone.
