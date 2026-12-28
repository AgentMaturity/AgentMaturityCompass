---
"agent-maturity-compass": minor
---

An agent can have an AI of its own. In **Setup** you choose a company and then one of its models. On the page **Chat**, a new chat with the agent begins with the AI of its last finished **Setup**. When another AI has to answer, the chat says why.

`amc agent add` and `amc provider add` ask in plain words which AI an agent uses. The new flag `--key <name>` names the key for an address of your own, and `--key none` says that it needs none. `amc provider add` shows the address and the name of its key together, and signs nothing before your yes. It changes one agent and leaves the others as they are. The agent gets a path of its own on the gateway when it needs one, and `amc agent add` says when a new agent does. An agent whose path has limits (`refuseRequestFields`) stays at its host until you change the files yourself.

Page **Agents**, the page of an agent and its plan name the next step with the same words. A plan says how many other people have to say yes under the signed rules of the workspace. Every part says when chats miss the rules of the agent. When a rule or a file has changed, one saved answer makes the new version.
