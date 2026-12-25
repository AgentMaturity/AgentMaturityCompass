---
"agent-maturity-compass": minor
---

Nine cards say what is true about an agent now: Score, Shield, Enforce, Vault, Watch, Comply, Fleet, Passport and A4. Each has one or two sentences, a few numbers and the next step. The Studio API gives them at `/api/v1/surfaces`. An AI in a chat with a folder reads them with the tool `amc_look`, and other programs do so through `amc mcp serve`. A passport can be made in a folder that AMC set up by itself. The terminal can do it in every folder (`amc passport create`), and in a folder with a long record it takes seconds instead of minutes.
