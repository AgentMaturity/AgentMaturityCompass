---
"agent-maturity-compass": minor
---

A question takes a pipe along now. `cat error.log | amc agent-loop run "Why did this fail?"` sends the question first and the text from the pipe after it. Before, AMC left the text out. A program that starts AMC with an open input that never says anything waits three seconds, and AMC then asks only the question.

`amc ask "Your question"` sends one question to an AI and prints only the answer, at a terminal, in a script or behind a pipe. `--ai` names the AI, `--file` takes a file along, `--json` prints one object for a program and `--continue` goes on in a copy. `amc -p` is the short form. A folder that AMC set up by itself answers without a passphrase, and the signed record says that nobody was at a terminal. A step that needs a yes is refused at once then.

freeze-exception: SH-UI - `amc ask` Ask one question and get only the answer.
