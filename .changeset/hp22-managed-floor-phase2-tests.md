---
"agent-maturity-compass": patch
---

Organisation floor phase 2 (HP-22), tested. The gateway no longer hangs on a request body with an unterminated JSON string (the shared duplicate-key check now refuses it). Under `models.allow` the gateway also refuses a `;` path parameter, a query parameter that names a model or deployment, a body `model` key spelt in another case, and an address where one model segment parses and another does not. Retention refusals from log rotation and the A4 memory policy name the organisation floor, and the doubled floor prefix on a required-hook refusal is gone.
