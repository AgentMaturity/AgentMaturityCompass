---
"agent-maturity-compass": minor
---

`amc` alone opens a chat in the terminal, in every folder. The first time you choose an AI from a list, and after that AMC takes the one that you used last. The menu is `amc menu` now, and `amc up` prints the link for the browser. The source installer offers the chat in the terminal at its end. Without a terminal `amc` gives the score of the folder as before, and `amc --no-menu` does so too.

`/score`, `/shield`, `/enforce`, `/vault`, `/watch`, `/comply`, `/fleet`, `/passport` and `/a4` show the eight products of AMC and A4 in the chat, each with one sentence, a few facts and the next steps. A step runs in the chat or opens its page. Your AI can explain a card and gets a shorter form of it. `/amc` shows all nine. In the shell, `amc look` prints them, and `amc shield` prints one.

`/rename` gives a chat a name. `/resume` finds a chat by its name or by a word that was said. `/` alone shows everything. The menu, the lists and the search for an old question work with numbers for a screen reader. Questions and lists break between words in a narrow window.

Before a step that needs your yes, the chat in the terminal shows what would happen and the keys: `y`, `n`, and `?` for who may answer, until when, and the number of the request. The line under an answer says "changes not checked" when no check is set up for the folder.

freeze-exception: SH-UI - `amc menu` Show what you can do in this folder, and choose one.
freeze-exception: SH-UI - `amc look` Show what AMC knows about your agent: the eight products and A4.
