---
"agent-maturity-compass": patch
---

The signing statement a person reads before typing their password (command line and Studio, one builder) now shows the reason text itself beside its digest, and the request's full call arguments as canonical JSON on one line, cut at 4,000 characters with a stated marker and the SHA-256 of the whole. Values are escaped so none can add a line of its own. The format is versioned: new records carry `statementVersion: 2`, and signatures made before this change (no version) still verify under the version 1 rule. An older AMC refuses a version 2 record.
