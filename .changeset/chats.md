---
"agent-maturity-compass": minor
---

You can put a chat away without ending it. It leaves the list, stands under **Put away**, and comes back with its next message or when you press **Bring it back**. Chats that were closed for good stand in the same place, to read. A finished chat that holds only words can go on in a new one. `docs/CHATS.md` explains it. New routes: `GET` and `POST /api/v1/chats/marks`.

The terminal knows your chats by name. `amc sessions list` shows the ones you began in the browser and the ones of the terminal, and words after it find a chat by its name. `amc session open`, `rename`, `away` and `back` go on with a chat, name it and sort it. `amc chat --continue` passes over chats of the browser and names the command that copies the newest one.

freeze-exception: SH-UI - `amc session open` Go on with one of your chats. Name it by its number or its name.
freeze-exception: SH-UI - `amc session rename` Give one of your chats another name. An empty name ("") brings back its first words.
freeze-exception: SH-UI - `amc session away` Put a chat away. It leaves the list and does not end.
freeze-exception: SH-UI - `amc session back` Bring a chat that you put away back into the list.
