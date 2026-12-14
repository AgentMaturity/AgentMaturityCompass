# Share a signed agent summary

An operator with an existing [A2A 1.0](https://a2a-protocol.org/latest/specification/) text agent can share a small discovery card. The card tells a reviewer which diagnostic the operator is describing, how far its evidence reaches and where to request the matching replay. Discovery starts off. Studio never publishes the agent, its passport or its evidence bundle.

## Before you share

Use a signed SQLite workspace in owner mode. Pin the monitor key you recorded when you set it up. Run a diagnostic for one agent. Keep the original run ID. This command needs an Ed25519 artifact key that AMC can use locally. It refuses unavailable keys.

1. Make a private bundle and agent passport for the same run. Use a private output directory. If this is your first passport, initialize the passport policy with `amc passport init`.
2. Use an HTTPS address you control for an existing text agent with the A2A HTTP+JSON binding. AMC does not start that service or test whether your endpoint implements the protocol.
3. Choose a separate HTTPS origin for private replay. Require authentication and authorize each reviewer. A digest in a URL offers no access control.

```sh
amc bundle export --agent default --run latest --out private.amcbundle
amc passport create --scope agent --id default --out private.amcpass
amc passport card private.amcpass --bundle private.amcbundle \
  --name "Oak desk" --endpoint https://desk.example/a2a \
  --replay-origin https://review.example
```

Replace the example domains and display name. The preview sends nothing. It checks both archives, compares the calculation manifest with the newest sealed run for that agent and displays the proposed fields. It rejects archives over 64 MiB for the passport or 128 MiB for the bundle.

**Before approving**, review every public field, including the name, domains, times, fingerprints and counts. Arrange access to the exact verified bundle at the displayed address, `https://review.example/<sha256>.amcbundle`. The bundle can contain sensitive records. Keep it off the public web. AMC never uploads it or checks the remote copy.

Repeat the same command with `--approve REVIEW_DIGEST`. For a fixed local port, include `--port 9501` in both commands. Otherwise AMC prints a free local address. Only `GET` and `HEAD` on `/.well-known/agent-card.json` serve the summary. To allow other clients, route just that path through your HTTPS service. Do not expose the workspace, Studio, or the bundle directory.

Stop the command with Ctrl+C. The listener ends within one hour or when the passport expires. Revoking the passport or replacing the signing key also stops the server from returning that card. A downloaded copy can outlive the listener. Recheck current revocation information before relying on it.

## What a reviewer checks

- Obtain the artifact public key and monitor fingerprint from a trusted source outside the card and bundle. Verify the card with an A2A client using the pinned key and `EdDSA` only. Check the key ID against the SHA-256 of the canonical public key PEM. Never follow a key URL supplied by an untrusted card.
- In `capabilities.extensions` locate `urn:amc:agent-evidence:v1`. Its `params.credential` is a compact JWS. Verify the inner signature, expected issuer `urn:sha256:<key-id>`, audience (the expected agent URL), subject (display name), issue time and expiration. Match `evidence` to the extension parameters excluding `credential`. Reject an expired, revoked or unexpected signer even if the cryptography passes.
- Read `reach` as a count of diagnostic questions with one or more evidence references in the indicated window. It does not measure task success. `UNMEASURED` means there is no usable evidence mix. A mixed run reports the weakest recorded tier. Older runs with only rounded percentages show `UNMEASURED`. Run the diagnostic again for an exact breakdown. The signature is self-issued. It establishes who recorded the summary. It cannot certify safety, legal compliance or control of the advertised endpoint.
- After separately obtaining permission, download the private replay, compare its SHA-256 with the signed value, then verify the archive offline with the pinned keys.

```sh
amc bundle verify private.amcbundle --pubkey artifact-seal.pub \
  --expect-monitor MONITOR_SHA256 --json
```

This verifies the archive and its recorded evidence. It does not repeat the original model calls or prove that every action was recorded. See [Evidence trust](EVIDENCE_TRUST.md) and [Agent Passport](AGENT_PASSPORT.md).
