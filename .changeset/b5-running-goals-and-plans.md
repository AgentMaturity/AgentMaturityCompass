---
"agent-maturity-compass": minor
---

You can give the AI a goal in a chat that works in a folder. Type `/goal` and what should be true at the end, and choose how many rounds it may take. AMC runs the checks of the folder after each answer that changed files, and only checks that pass make the goal reached. **Stop going on** or `/goal off` ends it. After a check that failed, **Let the AI repair it until the checks pass** starts the same.

A command in the background says when it ends: a line in the chat, a notice when you look at something else, and a button that lets the AI look at the result. A quiet chat stays ready while the command runs, until another chat needs the place. Chats without a running command give their place first.

`@` in a chat with a folder shows your helpers above the files. A press writes down which helper the AI should use.

**Draw it** stands above a diagram that the AI wrote as text. The AI then draws it, and **Show it** opens the drawing beside the chat.

A question at a set time can be about a folder. On the page **Schedules** an owner ticks **May read the files of this folder** and signs with the password. The AI lists, searches and opens files, and it changes none. When an owner changes the tools of the folder, the plan waits until it is signed again. In a schedule file the same is `scope: ["READ_ONLY"]` beside `dispatch`, with `toolsDigest` and `maxSteps` inside it.

When an AI lists files with the newest first, each line says when the file last changed.

`GET /api/v1/schedules` has `files`, and `reads` for each plan. `POST /api/v1/schedules` takes `readsFolder` and `maxSteps`.
