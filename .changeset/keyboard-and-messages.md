---
"agent-maturity-compass": minor
---

AMC has shortcuts for the daily things: a new chat, stop an answer, copy the last answer, choose the AI, go to the next chat, open the settings. Command+/ or Ctrl+/ shows them all. A shortcut presses a button that stands on the page, so roles and locks count for it too. No shortcut says yes to a request.

You can give each action other keys, or none, under **Settings**, **Keyboard**, **Shortcuts** (`keys.own`). AMC refuses keys that the browser keeps and a letter without Command, Ctrl or Alt, and it says which action has the keys already.

AMC can tell you when an answer is ready and when an agent needs you. The title of the tab says it always. Your browser shows a notice after you allow it under **Settings**, **Sounds and messages**. The settings are `messages.answer-ready`, `messages.needs-me` and `messages.show-names`. A notice never holds words of a chat, and it cannot say yes.

You can leave the chat while the AI answers and still hear that the answer is ready, on every page of AMC. `messages.sound` gives each notice the sound of your computer. `messages.quiet` holds notices back in quiet hours, for example `22:00-07:00`, and one notice afterwards says how many there were. A stop of every agent still comes through. During long work `messages.progress` can tell you every 10, 30 or 60 minutes how many steps the AI took.

You choose the page AMC opens with (`start.page`): Home, the last chat, a new chat, Approvals or the page you left. A press on Home is still Home.

When you come back after more than four hours, Home says what happened since: answers that are ready, requests that ran out of time, what agents changed and a score that moved. Each line opens the place it was counted from.

When nothing needs you, Home ends with one small tip for the day. **No more tips** ends them (`start.tips`).

You choose what Enter does in a chat with the setting `keys.send`: it sends, it sends only a text of one line, or it always starts a new line. In the last two cases Command+Enter or Ctrl+Enter sends. While an answer is being written, Shift with them sends the other way once.

`keys.spelling` switches the spelling marks of the browser on or off in the message field.

Find opens more than pages. It knows your chats and agents by name, every setting, and things to do on the page, each with its shortcut. What you type stays in the page. Its last row looks for your words in everything that was said in your chats, on your own AMC.

Command+B or Ctrl+B shows and hides the list of chats.

The Mac app follows what your account says about notices: which ones come, names, sound, quiet hours and news during long work.

In the terminal chat, `/keys` shows your keys and gives an action other ones, for a terminal that needs Ctrl+J, Ctrl+R or Ctrl+G itself. `/keys vim` switches vim keys on. The settings are `terminal.keys` and `terminal.vim`. A message of several lines that arrives at once is drawn only once now.
