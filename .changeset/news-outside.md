---
"agent-maturity-compass": minor
---

AMC can tell people in Slack, in Microsoft Teams or at a web address of their own that an answer is ready, that a question waits, that work by plan ended, and that a test by plan did not pass. An owner adds the place in Connections under "Messages to people" and says what may go there. Each person then chooses the news about their own work in Settings under "Sounds and messages". Both are off at first.

A message holds the agent, the time and how it ended. It holds no name of a person, no name of a chat and no word of one. AMC keeps the whole address in the key store and shows only its host.

`amc integrations add` takes the types `slack` and `web`, and works without `--link-base-url` for places with a private address.
