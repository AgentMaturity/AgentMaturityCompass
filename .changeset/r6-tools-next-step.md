---
"agent-maturity-compass": minor
---

Score, Shield, Enforce, Vault, Watch, Comply, Fleet, Passport and A4 stand beside each chat. Each card says one plain sentence and names the next step.

- **Shield.** Press **Test it**, and AMC asks the AI of your chat eight tricky questions. The card names this AI before you press, and says where it runs and whether that can cost money. Afterwards you can read each question and each answer. In a chat in the terminal, `/shield` does the same. `amc assurance run --ai ollama/llama3.2` names the AI yourself.
- **Enforce.** One list says what an agent may do without a question, after your yes, and not at all. It is the same list on the card, on the page of the agent and where you change it. The card also says whether this chat may ask helpers.
- **Refused steps.** Home, Enforce and Watch count them in the same way, and each number opens the list of these steps.
- **Evidence.** The page says why the end of the chain is open. **Check again** repeats the check, for everybody who may read the records. The search goes through all records of today.
- **Compliance.** Each point says in one sentence what is missing and who can bring it.
- **Passport.** An owner saves the signed file with **Save the file**, at the computer where AMC runs. The page also checks a file that somebody gave you, and keeps no copy. Score, Passport and the reports say "No level yet" until AMC has seen enough work.
- **Assurance and Passport** begin with one question and its answer. What your role cannot do is grey, and the page says who can.
- **In the terminal.** `amc run`, `amc status`, `amc up` and `amc run --score-only` use the sentences of the cards and name the next step. The safety reports of `amc shield` have the green, yellow and red of your own terminal.

`GET /api/v1/passports/file` gives an owner the newest passport of an agent, and `POST /api/v1/evidence/check` checks the whole chain of records. In a passport, `maturity.overall` is `null` and the reasons name `NO_LEVEL_YET` while there is no level. `POST /passport/verify` also takes the content of a file as `data`.
