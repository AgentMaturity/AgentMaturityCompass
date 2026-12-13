# Pairing Flow (Universal Agent Onboarding)

Pairing provides a simple, least-privilege path to connect an agent machine without giving it owner credentials.

## CLI Flow

```bash
# Owner / Operator
amc pair create --agent-name "my-agent" --ttl-min 10

# Agent machine
amc pair redeem AMC-XXXX-XXXX --out ./agent.token --bridge-url http://127.0.0.1:3212
amc connect --token-file ./agent.token --bridge-url http://127.0.0.1:3212
```

## Security Properties

- Pairing codes are single-use and expire strictly.
- Redeem is rate-limited and audited.
- Redeem returns a signed lease token with bounded scopes/TTL.
- Agents cannot create pairing codes.

Relevant audit events:

- `PAIR_CREATED`
- `PAIR_REDEEMED`
- `PAIR_REDEEM_FAILED`
- `PAIR_REDEEM_RATE_LIMITED`

## LAN Mode

Studio binds to localhost by default. LAN mode opens it to a network you name:

```bash
amc studio lan enable --bind 0.0.0.0 --port 3212 --cidr 192.168.1.0/24
amc studio lan disable
```

The LAN config is signed at `.amc/studio/lan.yaml` (`.sig` beside it). The signed `--bind`, `--port` and `--cidr` values take effect when `AMC_BIND`, `AMC_STUDIO_PORT` and `AMC_ALLOWED_CIDRS` are unset; a set variable or a `studio start` flag wins.

When LAN pairing is required:

1. The owner creates a one-time code (`amc pair create --ttl-min 10`).
2. The client claims it with `POST /pair/claim`.
3. Studio sets a pair cookie, and `/auth/login` is then allowed.

The code is single-use, its expiry is enforced, and it is never put in a QR payload. Claims are audited as `PAIR_CLAIMED` and `PAIR_EXPIRED`.

## Installable Console (PWA)

Compass Console can be installed and opened offline (`src/console/assets/manifest.json`, `src/console/assets/sw.js`). It caches the static console assets and the last-known signed `/console/snapshot`; it never caches secrets, tokens, leases or approval payloads.
