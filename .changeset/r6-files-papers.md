---
"agent-maturity-compass": minor
---

You can give a PDF to every AI. When an AI takes no PDF, AMC reads the words of the file on this computer, and only its words go along. You can read them before you send. A scan has no words, so its pages go along as pictures when the AI sees pictures. This works with **+** in a chat, with `@report.pdf` and `amc ask --file report.pdf` in the terminal, and for a PDF in the folder of a chat. On Linux AMC needs `pdftotext` and `bwrap` for it.

The page **Old chats** and `amc sessions bring` take the ZIP file that ChatGPT or Claude sends you. AMC finds the chats in it, and nothing has to be unpacked.

**Keep this as a skill** keeps a letter in one piece. Mark a name or a date and press **Add a blank**. Next time, write what goes there after the name of the skill, such as `/letter "Rosa Lind"`. An answer that is a list of steps still gets one field for each step.

An answer or a whole chat can be saved as a Word file, with its headings, lists and tables. The line **Save as a Word file** stands in **More** under an answer and in the menu of a chat.

**I am showing my screen** covers the names of your chats and projects too: in the list, on Home, in Find and in the title of the window. The box says what is covered and what is not.

New route: `POST /api/v1/native-tasks/pdf-words` gives the words of a PDF. The options of a chat say in `pdfWords` whether this computer can read one.
