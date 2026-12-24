---
"agent-maturity-compass": minor
---

The chat can research a question. Press **+** and choose **Research a question**, or type `/research`. The AI writes a plan, you change its lines, and one press starts it. AMC asks part after part, on the web or in the files of your folder, and then has a report written. Small numbers lead from a sentence to its page or name its file. Below the report stands how many sentences name a source and which do not. `/research` in `amc chat --tools workspace` does the same with the files of the folder.

Word, Excel, PowerPoint and OpenDocument files go along with a message as words, on the page, with `@name` in the terminal and with `amc ask --file`. An agent that may read a folder reads them there too. AMC uses no macros, links or pictures of such a file.

With a key from OpenAI you can make a picture on the chat page. The price stands there first. The signed record says who asked, which AI made it and what it cost, and holds the fingerprint of the picture. Your own limit for a month counts pictures too. The new route is `POST /api/v1/a4/connections/picture`.

A formula in an answer looks like a formula. `amc ask --also <company/model>` prints the answers of two AIs to the same question, one below the other.
