---
"agent-maturity-compass": minor
---

An organisation can give every AI on a computer one text. It stands in the signed policy of the organisation as `person.textForEveryAi` and goes along with every chat, task, schedule and helper, before the files of the folder. A person reads it word for word on "What this folder tells the AI", with `amc instructions` and under each answer, and cannot change it. An older AMC does not know this field and refuses the whole policy, so update AMC on every computer first.

An organisation can name the only tool servers (MCP) that AMC may use, with `extensions.onlyMcpServers`: each one by its address or by its whole command. An older AMC refuses a policy with this field too.

The new page "Rules for an organisation" makes a draft of the organisation's policy by a form. The form also says how many people have to say yes, what a person signs with the password, what an agent needs before it acts on its own, and how long records stay. It shows each rule in one sentence and what the draft would change on this computer, and saves it as `policy.json`. An administrator signs that file with `amc managed sign` and installs it as root. The page signs nothing and writes nothing into the administrator's folder.

sdk-api: a session with a fixed context takes the text of the organisation when `organisationText` is true. AMC sets it for work that goes on after a person left.
