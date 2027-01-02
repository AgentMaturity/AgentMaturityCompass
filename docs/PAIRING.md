# Pairing Flow (Universal Agent Onboarding)

Pairing provides a simple, least-privilege path to connect an agent machine without giving it owner credentials.

## People and programs

For your first local account, type `amc account` in your own terminal in the folder of the workspace. It offers to start AMC when AMC does not run. Open the private link, choose a name and password and press **Go on**. Link your authenticator and save your recovery codes. See [Accounts](CONSOLE.md#accounts) for restrictions.

To add a reviewer, open your picture and choose **People and roles** as an owner. When **Invite someone** is available, choose the name and role, then **Make the first password**. Give the sign-in details privately. At the first sign-in the person chooses [a password of their own](RBAC.md#a-password-of-your-own-at-the-first-sign-in). With another person here you can no longer say yes to your own plans. For the agents you have on that day, that stays so when the person leaves. The box names the agents that are set up already: they stay set up, and only the next change of their plan needs a yes from somebody else. For other roles, use **Add** in Pro or `amc user add --username <name> --role <role>`.

### Watch Claude Code or Codex

1. Sign in as the owner on the computer running AMC. Open **Connect something** from **Connections** or **Find**. Choose **An agent I already have**, then **Claude Code** or **Codex**.
2. Enter the program folder, choose the agent and press **Show me what changes**. Check the files and expiry. For **Only watch**, choose **Start watching**. This records what the program reports. It cannot stop the program. For supported Claude Code versions in AMC’s trusted folder, **Check if AMC can refuse actions here** checks whether control is available. Review [hook limits](adapters/claude-code-hooks.md) first.
3. Open the program in that folder. In Codex, type `/hooks` and review the AMC hooks before trusting them. Use the program, then check **Evidence** for the first record. To disconnect, open the program in **Connections** and choose **Stop watching**. Earlier records stay.

In Pro, **Show the Terminal command** gives the command for your folder and agent. For the current workspace, preview with `amc connect hooks install --provider claude-code --mode observe --dry-run` or `amc connect hooks install --provider codex --mode observe --dry-run`. Remove `--dry-run` after review.

## CLI Flow

Use these commands for an agent that needs its own lease. A browser pairing code cannot issue that lease. For another computer, replace the loopback address with the reachable Studio address.

```bash
# Owner / Operator
amc pair create --agent-name "my-agent" --ttl-min 10

# Agent machine
amc pair redeem AMC-XXXX-XXXX --out ./agent.token --bridge-url http://127.0.0.1:3212
amc connect --token-file ./agent.token --bridge-url http://127.0.0.1:3212
```

## Security Properties

- Pairing codes are single-use and expire strictly.
- Redeem is rate-limited and audited. Refused codes leave at most ten audit rows a minute for each address and kind. The next refusal after that minute adds one row with the number of the others.
- Redeem returns a signed lease token with bounded scopes/TTL.
- Agents cannot create pairing codes.

Relevant audit events:

- `PAIR_CREATED`
- `PAIR_REDEEMED`
- `PAIR_REDEEM_FAILED`
- `PAIR_REDEEM_RATE_LIMITED`

## LAN Mode

### Over SSH

This way is encrypted, needs no pairing code and opens no door. When you work on the computer that runs AMC over SSH, `amc` and `amc account` print the line to type on the computer in front of you:

```bash
ssh -L 3212:127.0.0.1:3212 you@server
```

Then open the link or the address that AMC printed, on the computer in front of you. The port has to be the same on both sides. If it is in use there, start AMC on another port: `amc down`, then `AMC_STUDIO_PORT=3300 amc`.

### In your own network

Studio answers only its own computer by default. An owner lets a network in under **Settings**, **This computer**, **Open AMC from another computer** (shown with **Pro**), at the computer where AMC runs. The page offers the networks of this computer, never an address that the whole internet can reach, and asks for the password. It counts after you close AMC and open it again. When you invite somebody, the card with the first password says whether another computer reaches this AMC, with which address, and leads to this setting.

The way is not encrypted. Somebody in the same network could read your password and your chats. Use it only in a network that you trust, or use the way over SSH.

The same in a terminal. Without `--cidr` the command names your networks and changes nothing:

```bash
amc studio lan enable --port 3212 --cidr 192.168.1.0/24
amc studio lan disable
```

The choice is signed at `.amc/studio/lan.yaml` (`.sig` beside it). `AMC_BIND`, `AMC_STUDIO_PORT`, `AMC_ALLOWED_CIDRS` and the flags of `amc studio start` count first when they are set. A signed port other than 3212 counts also while no network is let in. If 3212 is busy, AMC takes a free port by itself; a port that you chose stays, and AMC says when it is busy. A change on the page writes a signed row: who, which networks, which port, on or off.

The AMC app opens for its own computer only. It does not start in a workspace that lets a network in, so turn that off before you use the app there. The page is made for a computer. A phone may show it, but it is not made for that yet.

The computer that runs AMC needs no pairing code for itself. If a reverse proxy stands in front of AMC, name it with `AMC_TRUSTED_PROXY_CIDRS` (`docs/SECURITY_DEPLOYMENT.md`), so that AMC does not take everybody behind it for this computer.

Another device needs a pairing code:

1. A signed-in owner opens **Your profile** and chooses **Create pairing code** under **Pair another device**, or **Make a code for a new device** in the settings. An owner can also run `amc pair create --ttl 10m` in the workspace. Give the ten-minute code privately to the person signing in.
2. On the other device, open **More ways to sign in** on the sign-in page. Enter your username and password, and the code under **Pairing code**. Choose **Sign in**.
3. AMC claims the code with `POST /pair/claim` and sets a pairing cookie before `/auth/login`.

The code is single-use, its expiry is enforced, and it is never put in a QR payload. Claims are audited as `PAIR_CLAIMED` and `PAIR_EXPIRED`.

<a id="installable-console-pwa"></a>

## Installable app (PWA)

AMC can be installed and opened offline (`src/console/assets/manifest.json`, `src/console/assets/sw.js`). Any page of AMC sets this up in your browser when you are signed in. On the computer where AMC runs, you need no account for it. It caches the static console assets and the last-known signed `/console/snapshot`; it never caches secrets, tokens, leases or approval payloads.
