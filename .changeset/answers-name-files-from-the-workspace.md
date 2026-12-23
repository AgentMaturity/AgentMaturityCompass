---
"agent-maturity-compass": major
---

Answers over HTTP name AMC's files from the workspace folder.

- A field of a Studio, `/api/v1` or bridge answer that names one of AMC's own files or folders (`path`, `sigPath`, `configPath`, `outFile`, `file`, `root`, `refs` and so on) now reads `.amc/...`. A program that opens such a file on the same computer joins the workspace folder and the answered name.
- A route that takes a file or a folder looks a relative name up from the workspace folder, so a name from an answer can go back to AMC as it is. This is new for passports, benches, benchmarks, assurance certificates, plugin packages and registries, notary attestations and signed files, federation packages, the files of an experiment and evidence to collect: AMC looked for them in the folder in which it was started. A relative `outFile` or `outDir` of these routes is looked up from there too. `GET /audit/binders/{binderId}/verify` takes the `file` that `GET /audit/binders` gives.
- Every one of these routes opens and writes files of its own workspace only. It answers 400 for a place outside it, for a link that leads outside, and, where it writes a file or lets the content out again, for AMC's own folder and for files that hold keys. Exports, packages and proofs under `.amc` are written as before. For a file elsewhere on the computer, copy it into the workspace first or use the command in the terminal, which takes any file as before.
- `amc plugin keygen` and `POST /api/v1/plugins/keygen` keep a `publisher.key` that is already in the folder and ask for another folder.
- The text of a refusal, the entries of an `errors` list and the file that a check names as its `artifact` are named from the workspace folder too. The host router names files from the host folder. `POST /api/v1/ci/init` answers `workflowPath` as `.github/workflows/amc.yml`.
- A field `workspace` that names the workspace itself holds the name of its folder, for example in `GET /api/v1/config/status`, `GET /compliance/report` and `POST /org/runs`. A trust token made by `POST /api/v1/passport/trust-token/issue` without a `workspaceId` names the workspace by its ID.
- `GET /api/v1/crypto/notary/status` and `/pubkey` no longer hold `notaryDir`, `configPath` and `logPath`. The notary's own `/readyz` answers the reason codes without the text behind them; the notary prints that text when it starts.
- `GET /api/v1/vault/keys` takes `kind=monitor`, `auditor`, `lease` or `session` and answers 400 to anything else.
- The routes about controlled files check that `manifestPath` lies in the agent's own folder before they look for the file, and answer `MANIFEST_PATH_INVALID` for any other place.
