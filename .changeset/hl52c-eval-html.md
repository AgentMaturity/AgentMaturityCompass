---
"agent-maturity-compass": minor
---

`amc eval suite run --html <path>` also writes one self-contained HTML page of the results: a Content-Security-Policy of `default-src 'none'; style-src 'unsafe-inline'`, no script, no link or image, and every string from the results escaped into text. The page carries the claim line the command prints. The page is written to a new file with mode 0600. Before the first attempt runs, a path whose folder does not exist, a path where anything already exists, and a path that names the `--out` file (the same real folder and name, without case on a case-insensitive volume) are refused.
