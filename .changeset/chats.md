---
"agent-maturity-compass": minor
---

You can put a chat away without ending it. It leaves the list, stands under **Put away**, and comes back with its next message or when you press **Bring it back**. Chats that were closed for good stand in the same place, to read. A finished chat that holds only words can go on in a new one. `docs/CHATS.md` explains it. New routes: `GET` and `POST /api/v1/chats/marks`.

You can pin a chat to the top of the list, on its row or in its menu. With Pro you choose the order of the list (by day, by name, by AI, or copies below their chat) and see only what waits for a yes or only chats with a folder. New setting: `list.order`.

A chat that worked with a folder can go on in a copy that has all of its steps. **New chat from here** takes the whole chat along, where it took only a link before. When the rules for the tools of a folder changed, **Go on under the new rules** takes the chat along: the copy keeps the tools that it had and that the rules still allow. A chat with a very long result of a tool can be copied too, on the page, with `amc chat --fork-from` and with `/fork`: the copy holds the beginning and the end that the AI saw. The fork request of the API takes `whole` and `newTools`, and `forkSession` of the SDK takes `whole`.

The terminal knows your chats by name. `amc sessions list` shows the ones you began in the browser and the ones of the terminal, and words after it find a chat by its name. `amc session open`, `rename`, `away` and `back` go on with a chat, name it and sort it. `amc chat --continue` passes over chats of the browser and names the command that copies the newest one.

The list on the page shows the chats that you began in the terminal. You can read them there, and **Go on here** copies one with all its steps into a new chat of the page. With several accounts they stand only in the terminal, because their record does not say who wrote them. New routes: `GET /api/v1/chats/terminal`, `GET /api/v1/chats/terminal/<number>` and `POST /api/v1/chats/terminal/<number>/go-on`.

You can find a chat by words that were said in it. In the list, press **Look in what was said too** or Enter. In the terminal, type `amc session find <words>`. AMC keeps no list of the words and writes down nowhere what you looked for. New route: `POST /api/v1/chats/search`.

Chats that the usual clean-up moved into the signed archive stay in bookmarks, in monitoring reports, in the check before an update, in the view of traces and in the search for a privacy request, as long as their words are there.

You can delete a chat. Its words, their files and its name go from this computer, and AMC signs a note with the number of messages, the time and the account. The record still verifies. Legal holds and the keeping times of your rules count, and AMC says why when it keeps a chat. On the page it is in the menu of the chat, in the terminal it is `amc session delete`. New routes: `GET` and `POST /api/v1/chats/<number>/delete-words`.

Tidy many chats: press "Tidy" above the list, tick chats or all that are older than 30 days, and put them away, close them for good or delete their words. AMC asks with the number, says which chats are left out and why, and can be stopped in between. After deleting it names the chats that can still hold the same words. When there is no room for another chat, a button opens "Tidy" with the oldest ones ticked. In the terminal `amc session away --older-than 90d` puts away what nobody used for 90 days.

Save a whole chat from its menu: as text, as a page to print or to keep as a PDF, and with Pro for somebody who checks it, with every word or as the signed record alone. AMC shows the command and the fingerprint for the check. `amc session export` now says how many parts of the content it could not read. New route: `GET /api/v1/chats/<number>/page`.

A chat whose answer came while you were somewhere else gets a dot in the list, and a button above the list opens the next new answer. **Mark as unread** in the menu of a chat brings the dot back. Chats from before the update count as read.

You can hide the list of chats beside a chat, bring it back, and make it narrow or wide. New settings: `list.hidden` and `list.width`.

Chats can have a project name. Choose **Project** in the menu of a chat, group the list with **By project**, and see what a project cost with `amc usage --by project`. It counts only your own chats, also the ones that you closed for good.

**New private chat** starts a chat whose words go when you end it. AMC asks once, deletes the words and keeps a signed line that the chat took place. The AI gets no lines from **About you** there. Folders, the web and Gemini do not work in a private chat yet. An owner can switch private chats off for the workspace: `rules.private-chats`.

Old chats can leave the list by themselves after 30 days, 90 days or a year. They stand under **Put away**, and nothing is deleted. Pinned chats and chats that wait for you stay. New setting: `list.put-away-after`, never at first.

freeze-exception: SH-UI - `amc session open` Go on with one of your chats. Name it by its number or its name.
freeze-exception: SH-UI - `amc session rename` Give one of your chats another name. An empty name ("") brings back its first words.
freeze-exception: SH-UI - `amc session away` Put a chat away. It leaves the list and does not end.
freeze-exception: SH-UI - `amc session back` Bring a chat that you put away back into the list.
freeze-exception: SH-UI - `amc session find` Find the chats in which you or the AI said these words.
freeze-exception: SH-UI - `amc session project` Give one of your chats a project name. An empty name ("") takes it off.
freeze-exception: SH-UI - `amc session delete` Delete the words of one of your chats, after a question. A signed note stays.
