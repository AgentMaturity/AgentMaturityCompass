# Before making the security checks mandatory

A repository administrator needs to activate these checks. A workflow in a local checkout does not change GitHub settings. Confirm the repository has the required GitHub features. Review changes to the workflow, scanner, rule selection and test matrix with a security owner.

| GitHub check | What must happen |
| --- | --- |
| CodeQL for JavaScript and TypeScript | The [pinned analyzer](https://github.com/github/codeql-action/releases/tag/v4.39.6) must finish. Also set [code scanning merge protection](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/manage-your-configuration/set-merge-protection) so new alerts at the agreed severity block the merge. |
| Review dependency changes | [Dependency review](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependency-review) compares the pull request with its base. New vulnerabilities at moderate severity or above block this check. The separate runtime audit still covers the installed release. |
| Scan tracked files and Git history | A full checkout must pass two scans. The first reads the index. The second reads every fetched ref, including merge changes. Any match blocks this check pending private review. |
| Security controls S1 to S20 | The pinned install and build must pass. Each named case in [the matrix](../../tests/security/control-matrix.json) must run and pass. The tests exercise the interfaces listed in the [threat model](THREAT_MODEL.md). |

Run a pull request on an isolated branch before requiring these checks. Check their results on a fork where applicable. Require all four on protected branches and verify a failing test actually blocks a merge. Enable GitHub secret scanning and [push protection](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) separately. Record the rules, scope, reviewer and date.

## Local checks

Use a fresh full checkout and Node 22 with pnpm 10.33.0. Install [Gitleaks 8.30.1](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1) from a verified release for your platform. AMC uses its [MIT-licensed CLI](https://github.com/gitleaks/gitleaks/blob/v8.30.1/LICENSE). The workflow checks the Linux binary archive against its pinned SHA-256 before extraction.

```sh
pnpm install --frozen-lockfile
pnpm run build
node scripts/security-control-tests.mjs
bash scripts/scan-repository.sh /absolute/path/to/gitleaks
```

The scanner returns zero when both scans pass, 10 when matches need review and a different nonzero result when a check cannot complete. It prints counts by default. To inspect names and rule types on a trusted machine, run with `AMC_PRIVATE_SCAN_PATHS=1` outside CI and redirect to a private file. Protect that file and the temporary checkout. The scanner does not test any credential. Never send a candidate value to a provider to see whether it works. Review the provenance privately, rotate any exposed material, and preserve evidence before deciding how to handle old history. Repository ignore files and inline allow comments cannot clear this check.

The [pnpm policy](../../pnpm-workspace.yaml) permits installation hooks for SQLite, esbuild and the PKCS#11 binding. Two [explicitly ignored hooks](https://pnpm.io/10.x/settings#ignoredbuiltdependencies) stay disabled. At version 2.21.0 the Google SDK prints a message. At version 7.6.6 protobufjs checks a version convention. Reassess both choices on upgrade. A new ignored-build warning fails the fresh install check.
