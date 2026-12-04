---
"agent-maturity-compass": minor
---

`amc eval suite rank` prints each arm's variant id and role ("no variant file (role unknown)" for a results file without one). It now refuses variants whose provider or `--model` differ, and, between results files from `--variant` runs, a different resolved model, base URL, step limit or judge route, naming the field. Persona and switches may differ. A results file with a variant section is not ranked against one without.
