---
"agent-maturity-compass": minor
---

You can go back in the terminal chat as you like. `/rewind 3` offers `files`, `both` or `chat`. With `chat`, only the chat goes back, in a copy that ends before answer 3, and every file stays as it is now. `/rewind 3 notes.txt` puts back one file, and `/fork 3` goes on in a copy that ends after answer 3. The first chat stays as it is, and `/fork cancel` goes back to it. The signed record says that you asked for it and that the files stayed.

`amc chat` shows a summary of what Claude and Gemini thought, as the page does. Ctrl+T shows it while the AI works, and `/show thinking` shows it afterwards. Your setting "Ask for a summary of the thinking" counts in the terminal too, and `--thinking-summary usual|always|never` says it for one start. `amc ask` takes `--set chat.summary=always`.

With "May use helpers" on, the AI of a new `amc chat` can send out helpers that read in your folder. The first lines say how many at once and for how long. `amc chat --set chat.helpers=on` does it for one chat, `/show 1` opens what a helper said, and `/plan` works beside it. A chat in a copy of the folder sends out no helpers, and the next chat in the folder can do it again.

You can give a PDF to Claude, Gemini and OpenAI Responses in the terminal: write `@report.pdf`, drop the file into the window, or type `amc ask --file report.pdf`. AMC sends the file as it is, and another AI gets nothing: AMC says first which ones read a PDF. A picture of your screen goes along under the name that your computer gave it.

A picture that you copied goes into the terminal chat with Ctrl+V on Linux too, and with Alt+V on Windows. On Linux AMC uses `wl-paste` or `xclip`, and it names the program when it is missing. Over ssh it says that the clipboard is on your own computer.

The report of `amc run`, the one of the first start and `amc mirofish` use the colours of your own terminal. Names, headings and the commands to type next have the usual colour of the window, so you can read them on a light ground too.

Ctrl+O shows the steps of the last answer in the terminal chat: what the AI read, changed and ran, and the checks of your folder, with up to 20 lines of each. On the page, Control+O on a Mac and Ctrl+Alt+O elsewhere open and close them. `/keys` and the shortcuts under Settings give this action other keys.

`/compact parts` gives each part of the chat a number. You type the numbers, such as `3-6`, then the file in your folder with your own short form, and your reason. When AMC refuses, it says why, and the chat is as it was.

When nobody answers a question for a yes in time, the terminal says how many minutes are over, that nothing was allowed, and that you can ask again.
