# Electronic Signatures

AMC supplies technical controls for electronic signatures: a signature with a stated meaning, password re-entry at the moment of signing, a record bound to what was signed, and a manifest an inspector can read. AMC does not make a system compliant. Compliance with 21 CFR Part 11 or EU Annex 11 is the customer's validated process: validating the system for its intended use, the written procedures for who may sign what, account issuance, password rules, training, periodic review, and the certification to the regulator that electronic signatures are the legally binding equivalent of handwritten ones all belong to the customer.

Two limits apply to every signature, and AMC states them in the docs and in `amc esign verify` output:

- Anyone who holds this workspace's signing keys can forge a signature record. Version 1 signatures are attested by the workspace keys (the record says `attestation: "workspace-key"`), not by a key only the signer holds.
- AMC cannot tell that two accounts belong to two different people. Issuing one account to one person is the customer's procedure.

Electronic signatures are implemented but not yet tested (HP-40).

## How a signer is identified

Signing uses the user name at sign-in and password re-entry at every signing. On the command line the signer first signs in with `amc approvals login`, which asks for the user name and password of an existing active local user and writes a private session file. At every signature AMC asks for the password again, on the signer's own terminal, and checks it against the signed users file for the user of that session. That session ends at its expiry (5 to 60 minutes), on logout or revocation, on a role change and on a password change. In Studio the session is the Studio sign-in itself (the browser session cookie, eight hours by default), which ends the same ways; the password is asked again at every signing there too.

AMC has no second authentication factor. It never describes this mechanism as anything more than a user name at sign-in and a password at every signing. Whether that meets your reading of the regulations is your validation decision.

On the command line the password is read only from a hidden prompt on an interactive terminal. There is no flag, environment variable or redirected-input path for it. On the command line, signing refuses when standard input is not a terminal, when the workspace is in agent mode, when the shell carries an agent marker, and when `AMC_NO_SIGN=1` is set. Studio has no terminal to check; it requires a person's own Studio sign-in instead (never the admin token or an agent lease) and also refuses when `AMC_NO_SIGN=1` is set. An account with the `AGENT` role can never sign, and the policy refuses `AGENT` as a signer role. Each command allows three password attempts, and each failed attempt is written to the ledger as an `ESIGN_REAUTH_FAILED` row with the user id and a reason code, never the password. Signing is not offered inside native chat: run the signing command in a separate terminal. Studio signs approval decisions through its own route, described under "Signing in Studio".

## What a signature records

Each signature is an `amc.esignature/v1` record, written once and never edited. It lives in the ledger's hash chain as an `audit` row with `auditType: "ESIGNATURE"` in its own sealed session `esignature-<signatureId>`. The record holds:

- the signed record (`approval-decision`, `validation-package` or `record-digest`) and its digest;
- the meaning, with its label: `authorship`, `review`, `approval`, `responsibility`, or an organisation meaning `org:<slug>` defined in the signed policy;
- the signer's user id, user name, printed name, roles at signing, the digest of the users file checked, and whether the account was created by another signed-in person or self-provisioned;
- the signing time from the host clock, and, when a time-stamping authority is configured, an RFC 3161 token over the record kept beside it;
- the digest of the exact statement printed before the password prompt, and the statement's format version;
- what was re-verified (never the secret): the method, the session digest, when the session was issued, the last password change, the failed attempts, and either the terminal and operating-system account (command line) or `channel: "studio"` with `tty: false` (Studio; an AMC version older than the Studio route refuses such a record);
- the esign policy in force, when there is one.

For an approval decision, the statement names the request, the tool and action class, the request binding digest, the decision, and the reason. The current format (version 2, `statementVersion: 2` in the record) shows the reason text itself beside its digest, and the request's full call arguments as canonical JSON on one line. Every value is escaped onto its line, so a reason or an argument cannot add a line of its own. Arguments longer than 4,000 characters are cut there, with a line saying so and the SHA-256 of the full canonical arguments; a reason longer than 1,000 characters is cut the same way and keeps its digest. A request that did not keep its arguments says they are bound only by the request binding digest. A signature from before this format names no version and is verified under the version 1 rule (the reason digest and the top-level arguments only); a signing path that does not have the reason text at hand also signs in version 1. What is signed is always the statement that was shown. An AMC build from before version 2 refuses a version 2 record.

The printed name is the user's full name when the account has one (`amc user add --full-name "Alice Example"`), and the user name otherwise. The name is fixed in the record at signing.

## The esign policy

Signatures are off until an owner installs a signed policy. With no policy and no organisation floor selector, approval requests, decisions, binding digests, quorum results and command output are exactly as before.

```yaml
schema: amc.esign-policy/v1
meanings:
  - { id: "org:qa-release", label: "QA release approval" }
rules:
  - select: approval:version
    decisions: [APPROVE_EXECUTE]
    meanings: [approval]
    roles: [APPROVER, OWNER]
  - select: approval:subject-erasure
    meanings: [approval, responsibility]
  - select: approval:class:DEPLOY
  - select: validation-package
    meanings: [review, approval]
    roles: [AUDITOR]
reauthentication: { method: password }
```

Selectors are a closed set: `approval:version` (version approvals and evolve landings), `approval:subject-erasure`, `approval:class:<ACTION_CLASS>`, `validation-package` and `record-digest`. Unknown keys, selectors or meanings refuse the whole policy. A4 gate decisions are outside version 1.

```bash
amc approvals login --username owner --token-file ./owner.session
amc esign policy install --file ./esign-policy.yaml --session-token-file ./owner.session
amc esign policy show
amc esign policy remove --session-token-file ./owner.session
```

Removing a rule or the whole policy, and changing an act that needs a signature already, need an owner session at an interactive terminal.

**House rules**, **Signatures**, in **Pro**, shows everybody which acts need a signature, with which words and who may sign. An owner who signed in at the computer where AMC runs can ask for a signature at one more act there: tick it, choose what may stand under the signature, and type the password again. AMC adds one rule for each act at the end of the signed file and leaves the rest as it is. It refuses when nobody in this workspace could give the signature. `amc esign policy show` says whether the policy was last set in House rules or in a terminal, and so does the signed journal entry. Questions that already wait keep the rule they were asked with.

The policy is signed with the workspace policy key, each change is a sealed journal entry, and this machine keeps a high-water mark outside the workspace. A deleted policy file after a recorded install, an older sequence, or the same sequence with other bytes reads as invalid. When the policy files and this machine's mark are all absent, AMC reads the policy journal in the ledger: it reads as absent only when the journal is readable and shows no install, or shows a removal as its latest entry. A journal that cannot be read reads as invalid, because it could hide a recorded install. While the policy is invalid, AMC refuses to create approval requests and to record approvals; denials are still recorded.

An organisation floor can add `esign: { requireSelectors: [...] }`. A floor selector requires a signature whether or not the workspace policy names it; the workspace policy can narrow meanings and roles but cannot remove it. When an organisation floor is installed but cannot be verified, AMC cannot tell which approvals the floor makes need a signature, so it refuses to create approval requests, to record approvals and to sign until the floor is repaired (`amc managed show` explains); denials are still recorded. A machine with no organisation floor is not affected.

## Signing approval decisions

The requirement is fixed on an approval request when it is created, inside the signed request and its binding digest. A request created before the policy keeps its old rules; one created while the policy was on keeps its requirement after removal. Installing the policy prints how many pending requests were created without one.

```bash
amc approvals show <approvalId> --agent my-agent
amc approvals approve <approvalId> --agent my-agent --mode execute --reason "Reviewed" \
  --username alice --roles APPROVER --session-token-file ./alice.session \
  --expect-request-digest <sha256> --sign approval
```

`--sign` needs the session file and the reviewed request digest. An approval that the request requires to be signed is refused, and nothing is written, without a matching signature; this applies to terminal approvals in native chat and to an unsigned Studio decision (Studio answers HTTP 409 with `ESIGN_REQUIRED`). The quorum skips any such approval found on disk. An unsigned denial is always recorded and always denies, so a reviewer who cannot sign can still stop an action. A request that needs a signature also needs an AMC version that knows the field. When the decision is written, AMC reads the signer from the signed users file again: a user revoked, renamed or stripped of a role after the password was checked has no decision recorded, and the signature row left behind is an orphan.

`amc approvals show` prints one line per signature: the printed name and user name, the date and time in UTC, the meaning, the record, and whether the time is the host clock or attested by a time-stamping authority. A user renamed or revoked since keeps the recorded name, followed by the current name or "account revoked since".

## Signing in Studio

Studio signs approval decisions with the same mechanism: the user name at sign-in and password re-entry at every signing. It is never described as two-factor.

1. `GET /api/approvals/{agentId}/{approvalId}/signing-statement?meaning=<id>[&decision=<APPROVE_EXECUTE|APPROVE_SIMULATE|DENY>][&reason=<text>]` returns `{ statement, statementSha256, requestBindingDigest, requirement, limits }` for the signed-in user. The statement is built by the same function the command line prints, so it names the request, the call arguments, the decision, the reason and its digest, the meaning and the printed name. `decision` defaults to `APPROVE_EXECUTE` and `reason` to the text Studio records when none is given, because both are part of what is signed. `limits` are the responsibility sentence and the two limits above, to show beside the statement.
2. `POST /approvals/requests/{id}/decide` (or `POST /approvals/{id}/approve`) accepts an optional `esign: { meaning, statementSha256, password }` beside `decision`, `reason` and `expectedRequestDigestSha256`, which a signature requires. The response adds `signature: { signatureId, manifestation }`, the same one-line manifestation `amc approvals show` prints.

Every rule fails closed:

- Only a user signed in to Studio with a workspace account signs. The admin token, an agent lease and a session issued by the multi-workspace host router cannot; an admin-token decision on a request that needs a signature stays refused.
- The password is checked with the same function as sign-in, under a throttle of its own. Signing is reached only from a signed-in session, so failed `/auth/login` attempts, from this machine or any other address, never lock a signed-in approver out of signing. Five wrong passwords in 15 minutes refuse signing in that session; ten for the same account, across all its sessions, refuse signing for the account, so signing cannot be used as an unthrottled way to guess passwords. A decision about a skill in the browser (`docs/NATIVE_SKILLS.md`) asks for the same password and counts into the same limits, so it gives nobody more tries; a wrong password there is written as `OWNER_REAUTH_FAILED`. A wrong password answers 403 (not 401, so the console does not sign the user out), adds to these counters and writes an `ESIGN_REAUTH_FAILED` row whose `attempt` is this user's count of failed attempts on this request since their last success there; a throttled session or account answers 429 with `Retry-After`. Each request is one attempt.
- The signed record's `reauth.failedAttempts` is that same count at the moment of the successful signature (at the command line it is the failed tries before the successful one, at most 2). An AMC build from before this change reads only 0 to 2 there and refuses a Studio record with more.
- Studio recomputes the statement for the decision being recorded and refuses one whose digest differs from `statementSha256` (HTTP 409), before the password is checked.
- The same checks as the command line apply, in the same engine: the initiator cannot approve their own request, the same user cannot approve twice where distinct approvers are required, the requirement is the one fixed on the request when it was created, and an invalid esign policy or an organisation floor that does not verify blocks approvals. The initiator and repeat-approver checks also run before the password, so a refused decision leaves no signature row.
- A password crosses the network only when Studio's listening address and the client are both on this machine (loopback), or over TLS (directly or from a trusted proxy that reports HTTPS). On a network HTTP page Studio skips the password field. The server also refuses both the signing statement and the signed decision with HTTP 403 on plain LAN connections. A reverse proxy on the same machine that AMC is not told about makes every client look like loopback: declare it (`AMC_TRUSTED_PROXY_HOPS` and `AMC_TRUSTED_PROXY_CIDRS`) so Studio sees the real client and whether it used HTTPS.
- Studio never logs, audits or echoes the request body or the password. A malformed body is answered with a fixed message, never the parser's text, and the password field is blanked on every object the route holds once the decision returns. The project route also drops the password from the original parsed object on invalid submissions. JavaScript cannot wipe a string from memory.
- A request that needs no signature and carries no `esign` is decided exactly as before.

### Signing a project plan

Choose **Review plan and storage** in Approvals. On **Plan activation**, check the plan, the data classes, and the destinations. Select **Sign decision**. Choose Approve or Deny, state what your signature means and give a reason. Use **Show what I will sign**, read the entire statement and enter your own workspace password. After a disconnect, open the project again and check the votes before resubmitting. A plan decision cannot approve a simulation.

The project uses the statement endpoint above and submits to `POST /api/v1/a4/projects/{projectId}/approvals/{approvalRequestId}/approve` or `/deny`. Supply the reviewed `expectedRequestDigestSha256`, the same reason and the `esign` object above. The path chooses the decision. Omit `clientRequestId`. AMC rejects a signed request carrying that field so the retry store never receives a hash of the password-bearing body. The signing form stays outside the draft cache. The project must still accept the request after signing. A change during the signature step can leave an orphan signature without a recorded vote.

These controls apply to project plan decisions. The general approval commands cannot sign them. During a catalog storage hold AMC cannot append signature records. If a held catalog comparison requires a new electronic signature, keep work paused and follow the operator's recovery process. Never weaken the signature policy to complete the update.

## Signing files and validation packages

```bash
amc esign sign --file ./export.csv --meaning review --session-token-file ./alice.session
amc esign sign --validation-package ./review.json --meaning approval --session-token-file ./auditor.session
```

A file is signed by its name, size and SHA-256; a validation package by its package digest, binder digest and signer, and only when it verifies under the operator's pinned trust (the trust list and roots in AMC home), as `amc audit binder validation verify` checks it; the workspace's own keys alone are not accepted. AMC shows these digests, not the content: reviewing the content is the signer's procedure. The package is never changed. `amc audit binder validation verify <package> --against <workspace>` prints the signatures over the package beside the package result.

## Verifying and the manifest

```bash
amc esign verify --agent my-agent --approval <approvalId>
amc esign verify --file ./export.csv
amc esign verify --validation-package ./review.json
amc esign verify --all --since 2026-11-01
amc esign manifest --agent my-agent --out ./esign-manifest.json
```

Each signature is checked: its sealed ledger row, the embedded copy against the row, the chain link, the record digest, the recomputed statement, the policy journal entry, the signing time against the decision time, and any attested time. `amc esign verify` exits 0 when every required signature is present and valid, 1 when any present signature is invalid (invalid wins over missing), and 3 with `status: "esign-required-missing"` when everything present verifies but a required signature is missing. A signature row that no decision embeds is reported as an orphan and counts toward nothing. With `--all` (and in `amc verify`), a signature row that no longer reads (missing, unsealed, edited or malformed) is reported as `unreadable-signature` and makes the result invalid (exit 1), whatever `--agent` or `--since` narrow.

`amc.esign-manifest/v1` lists every record that has or needs a signature, with its requirement, its signatures and their status. It is a derived index, not a signature. A sealed signature session cannot be exported with `amc session export`, which needs a session that begins with session/open, so each manifest entry carries the stored ledger row instead. The audit packet adds `esign/esign-manifest.json` when the workspace uses signatures, and `amc verify` adds an `esign-signatures` check, which exits 3 when a required signature is missing (its status is then `esign-required-missing` and `ok` is false); with no policy, floor selector or signature, neither changes.
