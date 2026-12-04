---
"agent-maturity-compass": minor
---

`amc eval suite run --html <path>` also writes one self-contained HTML page of the results: a Content-Security-Policy of `default-src 'none'; style-src 'unsafe-inline'`, no script, no link or image, and every string from the results escaped into text. The page carries the claim line the command prints. A path that is a directory, a symbolic link or the `--out` path is refused before any attempt runs.
