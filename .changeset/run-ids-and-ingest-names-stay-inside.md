---
"agent-maturity-compass": minor
---

Run ids and ingested file names now stay inside their own folders.

- Use the returned run id. Strategy accepts one folder name or `latest`. Runtime accepts a relative id made of plain name segments. Both reject absolute paths. The firewall returns its decision without writing a run event for an invalid id. Fleet lifecycle lookup accepts a fleet run id, lifecycle id, parent run id or `latest`. Its direct file lookup must resolve inside the fleet lifecycle folder.
- Strategy rollback requires a signed run that matches its folder and agent. AMC checks the active route and backup against the signed fingerprints, including when the selector is `latest`. A missing required file, a newer active route or an older record without fingerprints stops rollback. Review the prior policy and apply it as a new approved change if a legacy run needs recovery. The API returns HTTP 404 for missing or mismatched records. A comparison that never changed a live route returns HTTP 200 with a `blocked` receipt. A comparison whose full record exceeds 16 MiB cannot be saved or applied.
- The evidence ingest route returns 400 for a filename with a folder component, an empty name, leading or trailing whitespace, a control character, more than 255 bytes or a value of the wrong type. It checks the original name before creating the temporary directory.
