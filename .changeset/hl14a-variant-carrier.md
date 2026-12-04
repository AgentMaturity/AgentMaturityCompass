---
"agent-maturity-compass": minor
---

`amc eval suite run` takes `--variant <file>`, a YAML or JSON file `{ id, role, personaFile?, switches? }` that makes the run one arm of a comparison. A malformed file, an unknown or repeated switch, a `control` arm that lists a switch, and a `control` whose persona contains a switch's keyword are refused before any attempt runs. The persona file is read beside the variant file and may not leave its folder. The switches enter the variant digest, the attempt sessions' composition and policy digests and the run key, and the results gain a `variant` section with the arm and the route it ran on, which `amc eval suite verify` checks. Without `--variant` nothing changes.
