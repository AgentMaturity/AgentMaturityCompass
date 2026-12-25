---
"agent-maturity-compass": minor
---

You can see what the AI changed in your files, line by line. Type `/diff` in `amc chat` for the last answer, `/diff chat` for the whole chat, or `/diff git` for all open changes of a Git folder. `amc session changes` shows the same outside the chat. On the page, press "What changed" under an answer: you see the files, the lines, which AI answered and who said yes. The list comes from the signed record of the chat, which AMC checks first. Keys are hidden, and files that usually hold keys are shown by name only.

You can put your files back. An owner presses "Put back" beside a file, or "Put my files back" in the menu of the chat. AMC first shows what happens to each file, then asks for the password. In `amc chat`, type `/rewind` or `/undo`. `amc session rewind` takes `--file` for single files. A file that somebody changed since stays as it is, and the signed record names who put the files back.

The AI can search the text of your files. A new folder offers `grep`, and `amc init --coding` offers `ls`, `glob` and `grep`. The search runs without a question, opens no file that the AI may not read, and says how many files it left out. An existing folder with an unchanged list of tools gets an offer that an owner signs. The search of another program through hooks stays refused, because that program opens every file.

Four tasks come with AMC. Type `/review`, `/security-review`, `/simplify` or `/init` in a chat. The first three send the lines that this chat changed along with the question; `/review 3` sends one answer and `/review git` all open changes of a Git folder. On the page "Changes", press "Let an AI review this". Keys are hidden, a file that the rules close is named without its text, and when nothing changed AMC asks the AI nothing. A skill of your own with the same name takes their place.

You can write remarks on single lines. On the page "Changes", press the number of a line, by mouse or by keyboard, and write what the AI should know. "Put 3 remarks into the chat" collects them in the message field, each with its file and its line. When a line changed in the meantime, AMC keeps that remark back and says so.

You can make a commit of your change. On the page "Changes", an owner presses "Commit these files…" in Pro, chooses files, writes the words and gives the password. In `amc chat`, type `/commit`. Only the chosen files go in, in your own name, and nothing is sent anywhere. AMC does not start the checks of your project and does not touch your key for signing; it says so and gives you the command to copy. The settings `code.commit-line` and `code.commit-record` add a line of your own and the number of the chat. A line that claims that a person checked the change is refused.

A file opens in your own editor. Each file on the page "Changes" has a button "Show in folder". Under Settings, "Files open in" (`code.editor`), choose VS Code, Cursor, Zed, Sublime Text, Xcode or a JetBrains program, and the file opens there at the first new line.

You see the files of the folder beside the chat. The menu of a chat that works in a folder has "Files of this folder". Look through the folders, find a file by its name, read it, and press "Ask about this file" to put its name into the message field. The view only reads, follows no links, and shows no text of files that usually hold keys.

AMC asks before a folder brings its own things. When a folder holds instruction files, skills, programs, a file with keys or tool programs that nobody trusted, Home and Chat say so. An owner reads the list and trusts the folder with the password, or anybody chooses "Look only". Under Settings, "Folders" lists the folders that this computer trusts and ends the trust in one of them. Each decision has a signed row without the path.

You go to another folder without looking for its address. "Folders" in your menu says which of your trusted folders run and opens them; for the others it shows the line to type. In a terminal, `amc folders` lists them and `amc folders open 2` starts AMC in the second one.

You can run your checks yourself. On the page "Changes", an owner presses "Run my checks" in Pro and sees which pass and what they printed. In `amc chat`, type `/checks`; `amc session checks` does the same outside the chat. The checks are the signed ones of the folder. They run inside the fence and without the internet. When a folder has none, the page shows the ones it finds in the project, and an owner adds them with the password.

AMC prepares a pull request. After a commit, an owner presses "Prepare a pull request…" in Pro, or types `/pr` in `amc chat`. AMC writes title and text from the commits, shows where the branch goes and the command that sends it, and links the right page of GitHub or GitLab. You type the command and open the page; AMC sends nothing.

freeze-exception: SH-UI - `amc session changes` Show what a chat changed in your files, line by line.
freeze-exception: SH-UI - `amc session commit` Make a Git commit of the files a chat changed; you choose the files and the words.
freeze-exception: SH-UI - `amc folders` List the folders that AMC trusts on this computer, and which of them run.
freeze-exception: SH-UI - `amc folders open` Start AMC in one of these folders, in this terminal.
freeze-exception: SH-UI - `amc session checks` Run the checks of this folder inside the fence, and show which pass.
