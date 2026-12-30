---
"agent-maturity-compass": minor
---

When you choose an AMC folder above your current folder, file names still start where you typed them. Without file names, `amc review` checks changes in your current folder, also in a project with its own Git. From your home folder, put a file into `~/AMC` and type `amc ask --file AMC/notes.md "What is in it?"`.

Press Ctrl+C at the folder question to stop `amc ask`, `amc review` or `amc pass`. A script knows a stopped `amc ask` by its end code, 3.
