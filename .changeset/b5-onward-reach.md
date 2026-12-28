---
"agent-maturity-compass": minor
---

In a chat, an AI asks for a folder or a web site that it needs, and an owner sends a branch from AMC.

An AI that needs a file in another folder asks for that folder in the chat. An owner reads its place, presses **Let it read there…** and signs, and the chat goes on. In the terminal chat, type `f` at the question, or `/add-dir ../api` before the AI asks. The AI reads and searches there and changes nothing.

When a command could not reach a web site, **Open the site…** stands under the answer. An owner signs, and the AI tries again in the same chat.

A chat that gets very long says so in one line above the box and offers **Go on in a copy**. The copy has all that was said, and its record is much shorter. A chat that is full offers the same when you open it.

On the page **Changes**, an owner sends a branch to GitHub or GitLab with **Send my branch…**. In `amc chat` it is `/pr send`. AMC shows the server, the owner, the repository, the branch and the number of commits. Your own Git then sends exactly that commit, once, and overwrites nothing. AMC starts no hook of the project and stops when a commit holds a file that usually holds keys. An AI cannot start this. Two signed rows name the person, the server and the commit, and **What leaves this computer** names this way out.

For programs that use the API: `GET /api/v1/changes/pull-request` says in `send` whether AMC can send the branch, and `POST /api/v1/changes/pull-request` sends it. `history.long` in a chat says that it gets too long, and `questions[].folder` names the folder that the AI asks for.
