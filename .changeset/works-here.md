---
"agent-maturity-compass": minor
---

When the rules of an agent are signed off and AMC does not run on a server, AMC no longer sends people to questions that only a server can use. The plan, Agents and the agent's own page say that the agent works on this computer, and the first button opens a chat with it. Home stops counting it as work that waits for you.

A chat with an agent now begins with its name and its job. The signed notes that AMC gives to every such chat hold the job from the approved plan: what it does, who gets its answers, its limits, what it must never do and what a good answer is. An agent that was built with an earlier version gets these notes when it is built again.

A chat that takes no more messages says so and offers a new chat. `GET /api/v1/a4/inbox` and `GET /api/v1/a4/projects/<id>` answer with `worksHere`.
