---
"agent-maturity-compass": minor
---

Open **AMC** beside a chat to choose Score, Shield, Enforce, Vault, Watch, Comply, Fleet, Passport or A4. Each card explains its result and offers a next step.

- In **Shield**, choose **Test it** to ask your chat’s AI eight questions. Check the AI and possible cost first, then read each question and answer. Use `/shield` in a terminal chat or choose the AI with `amc assurance run --pack security-starter --ai ollama/llama3.2`.
- **Enforce** shows which steps need approval, which can run directly and which are forbidden. Open the count on Home, Enforce or Watch to see the refused steps.
- **Comply** identifies missing evidence and who can supply it.
- In **Passport**, an owner can save a signed file. You can check a passport someone sent you without keeping a copy in AMC.
- When a command that you type needs the keys of the folder, AMC asks for them, and then the command does its work. `amc badge`, `amc run` and `amc quickscore --auto` do this too.
- Score and Passport show **No level yet** until AMC has seen enough work. In a passport, `maturity.overall` is then `null` and the reasons include `NO_LEVEL_YET`.

Owners can download an agent’s latest passport with `GET /api/v1/passports/file`. To check one, send a workspace path as `file` or the file’s base64 contents as `data` to `POST /passport/verify`.

freeze-exception: SH-UI - `amc assurance run --pack <pack> --ai <company/name>` chooses the AI that answers the test questions.
