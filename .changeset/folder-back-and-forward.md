---
"agent-maturity-compass": minor
---

"Put all back" and `/rewind` now ask what goes back: the files, the files and the chat, or on the page only the chat. The chat goes on in a copy, and the first one stays.

The words that AMC prepares for a commit now say which files were added, changed or removed. "Let the AI write it" asks an AI for them. The button "Commit these files…" stands in the simple view too.

The chat page lists the commands that run in the background, with what they print and a Stop for each one.

The page Folders starts AMC in another folder that you trust. The vault password of that folder has to be remembered on this computer.

The ready hook for Prettier takes over the plain settings of your project, such as `singleQuote` and `printWidth`.

After `amc init --coding`, AMC says exactly what commands may read. When its fence closed the folder `.amc` for a command, it says so.
