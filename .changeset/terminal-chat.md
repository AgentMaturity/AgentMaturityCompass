---
"agent-maturity-compass": minor
---

The commands of the terminal chat (`amc chat`) are easier to find. `/help` or `?` shows the ones that most people need, in groups, and `/help all` shows every one. `/new`, `/quit`, `/usage` and `/branch` work beside `/clear`, `/exit`, `/cost` and `/fork`. Words can stand behind a command at once, as in `/resume 2`. When a name is wrong, the chat says which one is near, and a line that begins with a path is a message.

The message box of the terminal chat takes several lines (Ctrl+J, Alt+Enter, `\` and Enter, or Shift+Enter where the terminal sends it), and a pasted text is one message. The up arrow and Ctrl+R bring back earlier questions of the folder, also from earlier chats. Ctrl+C empties a box with words in it.

You can type while the AI works. Enter gives your words to the AI before its next step, Tab lets them wait until the answer is there, `/queue` shows what waits, and Esc stops the AI. After a stop your waiting words come back into the box, and one line replaces the long report. A question of AMC waits until you stop typing, and the request stands right above it.

The chat loads the program for the next question while it waits for you.

The terminal chat shows each step of the AI while it happens: the file it reads, the command it runs, the change with red and green lines, and its to-do list. `/show 3` opens the whole output of step 3. After a refused step the answer ends with one line instead of the long report. When an AI does not answer, chat says why and what you can do, and `/status` keeps the details.

`/resume` finds an earlier chat by its words, as in `/resume invoice`, and shows a list with first words, time, answers and AI instead of long ids. The chat goes on with the AI, the tools and the limits it was begun with. The menu of `amc` offers to go on with your last chat.

`/model` shows a list of the AIs you can use, also those of other companies, and the chat goes on with the one you choose. Before another company gets the chat, AMC asks you once. `/model anthropic` lists the AIs of one company, and Esc ends the search for them. `/effort` says how hard the AI thinks, and `/mode` how often AMC asks you: as usual, plan first, or before everything. When a copy of a chat is refused before anything was sent, the chat before it goes on.

freeze-exception: SH-UI - `amc agent-loop run --fork-words` Copy only the words of a chat, so that another AI can go on.

`/context` shows what fills a chat, and `/compact` makes a long chat short: the AI writes a short form, you read it, and after your yes the next question goes on from it in a new chat. `/compact keep the numbers` says what has to stay, `/compact @short.md` takes a short form that you wrote, and `/compact parts` is the way with single ids. From 60 percent on, the line under an answer names `/compact`.

`/edit` or Ctrl+G opens your own editor for a long message. Tab completes a file name behind `@`, also one with blanks (`@"my notes.md"`), and `@src/` gives the AI the names in a folder. A picture goes along with a question: write `@photo.png` or drop it into the window. When an AI takes no pictures, chat says so before anything is sent and your words come back.

`/copy` puts the last answer into the clipboard, `/copy 2` the one before. `/export report.html` writes the chat into a page that a browser opens, asks first, never writes over a file, checks the page itself and shows the code with which somebody else can check it. When you leave a chat with tools, one line says which files the AI changed, how many commands ran, how often a person said yes and no, which questions got no answer, and whether a check ran after the last change. `/receipt` shows it at any time.

After a long answer the terminal gives a tone, and also when AMC asks something while you look away. The title of the window says whether AMC works or asks. The setting "Tell me when an answer is done" takes a message in place of the tone, or nothing.

`amc chat "What is due today?"` asks the question first and stays in the chat. `/btw What does net mean?` (also `/side`) asks something beside the chat: the answer comes from a signed copy without tools, and the chat goes on as it was.

`amc completion zsh` (or `bash`, `fish`, `powershell`) prints what the Tab key needs to complete the commands of AMC, and its help says where it goes. Three settings stay for the terminal: plain lines for a screen reader, no colours, and no menu.

freeze-exception: SH-UI - `amc completion` Print the names of the commands for the Tab key of a shell, so that people find them; it reads and changes nothing.

Tables in an answer stand in columns, or as one line for each cell in a narrow window. A link shows its address, and code has colours.
