---
"agent-maturity-compass": minor
---

AMC can ask a server of your firm in the place of an AI company. An owner names the address and the key for it, on the page **Connections** or with `amc models address`. The address counts for everybody in the workspace and stands in the signed file `.amc/ais.yaml`. The usual key of a company never goes to that address, and its key, `FIRM_AI_API_KEY`, never goes to the company. In a folder that came from somebody else the file counts only after a person trusted the folder, and the question about trust names the addresses. When the file does not check out, AMC asks no AI and says how to repair it. The menu of the chat, the receipt in the terminal, the record details and an exported session show where the questions went.

An exported session page has a new line that names these addresses. `amc session verify-export` still takes the pages that older versions wrote.

`POST /api/v1/a4/connections/keys` takes `address` when a key belongs to such a server. The answers of the chat options name the `address` of an AI, and a chat has `hosts`.

freeze-exception: SH-UI - `amc models address` Show or change where questions for an AI company go, for example to a server of your firm.
