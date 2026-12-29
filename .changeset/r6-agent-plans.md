---
"agent-maturity-compass": minor
---

Open **Approvals** and choose **Read it and decide** to review an agent’s plan. The plan shows who still needs to decide and says when nobody can.

In **New agent**, AMC asks before replacing your words with a suggestion. The plan combines your answers and explains each tool. The test chat identifies the first message that AMC wrote.

A finished Setup limits which tools the agent and its helpers can use. This applies in chats, scheduled work, editors and `amc ask`. An agent set up for advice alone gets no tools.

When someone joins or leaves, existing agents keep their plans. The next change needs the approvals specified by the current rules. Invitations stay open until enough people can decide.

Programs can read planned tools in `planned` on `GET /api/v1/governor/outcomes` and `scope.planned` in chat options.
