---
"agent-maturity-compass": minor
---

Commands that an AI runs inside AMC's fence now work in ordinary projects: with `node_modules`, in a copy made with `git clone`, beside a socket file of another program, and with up to 500,000 files. A command can read a file that shares its content with a file outside the folder, and cannot change it. A command that failed for this reason gets one line that says so. The signed record names closed folders and counts closed files.

On a Mac, tools such as `tsx` can use socket files in the temporary folder of their own command. On Linux, Node can read from a program that it started. Socket files and pipes of other programs stay closed.
