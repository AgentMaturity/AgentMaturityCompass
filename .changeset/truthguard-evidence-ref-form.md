---
"agent-maturity-compass": patch
---

Truthguard now accepts an evidence reference written as `evh:<event hash>`, the form the prompt pack uses for task evidence, instead of reporting it as not found. The Northstar system prompt now tells the model to cite a ledger event id or event hash.
