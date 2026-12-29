---
"agent-maturity-compass": minor
---

**Find understands everyday words, and an AI that costs nothing says so.**

- Find knows the words that people type: "1Password", "Claude", "migrate", "backup", "phone code", "language", "PDF". Little words such as "my" and "how do I" no longer stand in the way. On every page outside a chat it also lists what a chat can do, for example "Make a picture" and "Ask the same again and again", with the word to type after the sign /.
- An AI that runs on this computer, or that a plan covers, shows "No cost" on Connections and on the Agents page, and `amc usage` says "Cost: none" in place of "not known". A model that Ollama runs in its own cloud stays "not known", because it can cost money.
- `amc usage` ends after one sentence when no request falls in the time that you asked for.
- On a Mac, `ls -la` in a folder of AMC ends without an error. As on Linux, a command sees the size and the times of the folder `.amc` itself. What lies in it stays closed.
- The page of a tool program says beside its switch when the program is off in all your folders.
- In the chat of the terminal, a control character in the name of a file or of a program shows as text.
- On a busy computer, a list that needs longer no longer brings the notice "One request got no answer" on top of the page. The part of the page that waits says so itself.
- A new chat with Codex no longer shows a sentence about the price of an answer. Codex says itself who pays.

**For scripts:** each row of `amc usage --json` has a new field `unpaidRequests`: requests without a price that nobody pays by use. `cost` stays as it was. `GET /api/v1/usage` and the inventory of agents give 0 in place of null when all requests of a row are of that kind, and no longer count them as unknown. Words such as hospital, teacher, restaurant, online shop or lawyer lead to the example of the industry that fits, in Find, in a new agent and on the website.
