---
"agent-maturity-compass": patch
---

Require complete, unit-checked inputs for domain display scores. The public `assessDomain` and `scoreDomainPack` functions return `null` for incomplete inputs instead of inventing scores. Use the exported `level()` and `likert()` constructors for base levels and rubric answers, respectively.
