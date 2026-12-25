---
"agent-maturity-compass": major
---

Skills work in every run, also in a browser chat. A skill in AMC's home works in the terminal, in the browser and in an editor once a person accepted exactly that version; until then it waits. AMC also shows the skills in `~/.agents/skills`, reads skill files as other programs write them, and lets the AI read the other files of a skill, but nothing outside its folder and no file that usually holds keys. The report of `amc import <folder> --skills-and-settings` refuses what the copy would refuse, for the same reason.

New routes under `/api/v1/skills` for the signed-in owner: the list, with the state of each skill and the reason; one skill with its whole text, what the scan found, the limits that AMC applies and the addresses it names; accepting or removing exactly the version that was read, with the owner's password; and keeping a way of working from a chat as a skill. A removed skill moves to `<AMC home>/removed-skills` and comes back when it is accepted again. `docs/NATIVE_SKILLS.md` describes all of it.

What works differently. A skill that somebody put into AMC's home by hand waits until a person accepted it with `amc skills review`. A limit that AMC cannot read (`disallowed-tools`, `disable-model-invocation`, `user-invocable`, `paths`) refuses the skill, also when its name is written oddly. A skill that closes tools closes them when the AI starts it too, together with every tool that hands work to somebody else and, with `bash`, the terminal; they stay closed when the chat goes on later.
