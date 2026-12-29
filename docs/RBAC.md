# RBAC

AMC Studio enforces local-first role-based access control using signed `/.amc/users.yaml`.

## Roles
- `OWNER`: full control; can unlock vault, sign configs, issue certs, lift freezes.
- `AUDITOR`: verify/attest; can co-sign approvals where policy requires it.
- `APPROVER`: approve/deny execution intents; cannot mutate signed policy/targets.
- `OPERATOR`: run diagnostics/assurance/exports; no signing unless also `OWNER`.
- `VIEWER`: read-only reports/console.
- `AGENT`: read-only self-check and lease-scoped endpoints only.

## Security Model
- Passwords are stored as salted scrypt hashes in `/.amc/users.yaml`.
- `/.amc/users.yaml` is signed (`/.amc/users.yaml.sig`) by auditor key.
- If users signature is invalid, Studio enters read-only protection for write endpoints.
- Console authentication uses `POST /auth/login` and an HttpOnly cookie. Its name is `amc_session_` and ten letters that stand for the folder.
- Admin bootstrap token remains available for CLI/emergency operations.
- Internal `/api/v1` routes reject agent and lease credentials even when those credentials carry gateway or ToolHub scopes.

## Stay signed in, and lock AMC

A sign-in with a password lasts eight hours. In **Settings**, **Your account**, **Stay signed in** changes that for you: 1 hour, 4 hours or 8 hours, and up to 30 days where an owner allows it. A change counts from your next sign-in.

An owner sets the most hours for everybody in **People and roles**, **Rules for signing in**. The setting has a link to it. The rule can be 1 hour, 8 hours, 1 day, 7 days or 30 days. Without a rule it is eight hours at most. The rule allows a time and gives it to nobody: each person who wants a longer one chooses it in their own settings. The rule stands in the signed list of accounts, and a signed row says who changed it. When you choose more than the rule allows, AMC saves nothing and says so. A shorter time counts at once: AMC ends each sign-in with a password that is older, also the one of the owner who changed it. With a long time, choose **Lock after** too, so that AMC locks when nobody is there. Every AMC that opens this folder must have this version. An older one drops the rule when it saves the list.

**Lock AMC** in the menu under your letters locks every window of this browser. Only your password opens it again, and you go on where you were. Your AIs, chats and handed-over work go on meanwhile. **Settings**, **Your account**, **Lock after** does it by itself when nobody types or moves the mouse for 5 minutes, 15 minutes or 1 hour. It is off until you choose a time. Five wrong passwords make the lock wait 15 minutes. **Sign in as somebody else** signs you out.

While AMC is locked, every request of this sign-in gets 401 with the code `LOCKED`. `POST /auth/lock` locks, `POST /auth/unlock` with the password opens, and `POST /auth/here` says that somebody is there. A page of AMC sends the last one at most once a minute. AMC keeps only the last moment. Signed rows say when AMC was locked and opened.

What a lock does not do: somebody who can open the files of this computer can still read them, so use the lock of your computer too. Whoever types `amc` in a terminal here can still open the chats by a link. A sign-in by a link, by a company or in a hosted workspace has no password here, so it cannot be locked. Sign out instead.

## A password of your own at the first sign-in

When an owner invites you, adds your account on the page or sets a new password for you, the owner knows that password. So it does not count as yours. At your next sign-in AMC asks you for one of your own, before anything else. Then you are where you wanted to go. The new password has to differ from the one you were given.

Until then this sign-in can do two things: choose an own password, or sign out. A yes or a no with it counts nowhere. Every other request gets 401 with the code `OWN_PASSWORD_FIRST`, also from a program that uses the sign-in. In a terminal AMC says the same, and `amc up` gives the address for signing in instead of a link. There `amc user password <you>` sets an own password: type the new one twice, then the one you were given. **People and roles** shows **No own password yet** beside the name.

AMC asks nothing of an account that somebody made in the terminal with `amc user add`, or that an older AMC made. That changes when an owner sets a new password for it. People who sign in through a company or in a hosted workspace have no password here, so nothing changes for them.

What this does not do: AMC cannot see who types. An owner who uses the first password before you do could choose the next one too. Then the one you were given does not work any more, and a signed row says when that happened. So use it soon, and ask the owner when it does not work.

The signed list of accounts keeps the name of the person who made the password, and `GET /users` gives it as `passwordFrom`. Signed rows say who made the first password, who set a new one and when you chose your own. Every AMC that opens this folder must have this version. An older one drops the name when it saves the list. `POST /auth/own-password` takes `password` and `newPassword`.

## A second step at the sign-in

An owner always signs in with the password and six numbers from an app on the phone. Everybody else can add this second step in **Your profile**, **How you sign in**, **Add a second step**: type your password, scan the picture, type the six numbers and keep the eight recovery codes. Your other sign-ins end. In a terminal AMC asks for the six numbers too.

An owner can ask it of everybody in **People and roles**, **Rules for signing in**, **Who needs a second step**. All who have no phone linked are signed out, and their next sign-in begins with linking one. The owner's own phone must be linked first. Every owner reads a notice when somebody links a phone.

Lost your phone? Sign in and choose **Use a recovery code**. Without the codes, ask an owner: **Take the second step off** beside your name in People needs the six numbers of that owner. Every sign-in of yours ends then, and you and the other owners read who did it. Nobody can take the second step off an owner.

The signed list of accounts says who has a second step. When the file of the phone is missing or damaged, AMC refuses the sign-in and never goes on with the password alone. Every AMC that opens this folder must have this version. An older one drops the second step and the rule when it saves the list.

`POST /api/v1/account/second-step` checks the password and starts the linking, `POST /api/v1/account/second-step/off` is for owners, and `POST /api/v1/account/sign-in-rules` takes `hours` and `secondStep`. Each change writes a signed row, never with a key or a code.

## An account that ends, and somebody who answers for you

An account can have a **last day**, for example for an auditor on a visit. Choose it when you add or invite the person, or later in **People and roles**, **More**. At the end of that day on your computer the account counts as switched off: nobody signs in with it, and its open sign-ins stop. The records stay. An owner can change the day at any time, also when it has passed. An owner without a last day always remains.

While somebody is away, another person can answer. An owner opens **More** beside the name of the absent person, then **Somebody answers for …**, and chooses the person, the right (Approver, Auditor or both) and the last day. The person says yes under their own name, once for each question, and with a lent right never for their own question. AMC signs them out at the beginning and at the end, because their rights change. **End it now** takes the right back, and so do new roles for this person. The rights of an owner cannot be lent. A day lies within a year.

The signed list of accounts keeps the own roles and the lent ones apart, and every read decides what counts now. `GET /users` and `amc user list` show the own roles, and beside them what is lent and until when. Every AMC that opens this folder must have this version. An older one drops the days when it saves the list: then a lent right is gone, and an account with a last day stays open.

`POST /api/v1/account/ends` and `POST /api/v1/account/lent` are for owners. Each change writes a signed row with who gave what to whom, and until when.

## How you are shown, and the name for signatures

On **Your profile**, **Change how you are shown** sets the name AMC greets you with, one or two letters and a colour. Only you see them. In People, in approvals and in all records your name for signing in stays, so nobody can look like somebody else. They are settings of your account: `account.shown-name`, `account.letters` and `account.colour`. With **Pro** on they stand in **Settings**, **Your account** too.

You set your name for signatures once. When it has a mistake, an owner opens **People and roles**, **More**, **Correct the name** and types the six numbers from their own phone. Signatures that are there already keep the old name, because it stands in each of them. `POST /api/v1/account/name-for-signatures` does the same, and a signed row keeps the old name and the new one.

## Module API least-privilege policy

Studio authorizes protected `/api/v1` requests before dispatching them to a module router.

| Request class | Allowed roles |
| --- | --- |
| Ordinary read | `VIEWER`, `OPERATOR`, `APPROVER`, `AUDITOR`, `OWNER` |
| Explicitly side-effect-free analyzer | `VIEWER`, `OPERATOR`, `APPROVER`, `AUDITOR`, `OWNER` |
| Verification | `OPERATOR`, `AUDITOR`, `OWNER` |
| Attestation | `AUDITOR`, `OWNER` |
| Approval or execution-ticket issuance | `APPROVER`, `OWNER` |
| Operational state change | `OPERATOR`, `OWNER` |
| Secret, identity, signing, key, policy, certificate, or control-plane change | `OWNER` |

A4 Forge routes (`/api/v1/a4`, a preview served unless `AMC_A4_PREVIEW=0`) add pattern-matched classes beside these sets (`src/api/accessPolicy.ts`). `POST …/comments` and `POST …/presence` take the read roles, and the A4 router then requires project membership. `POST …/gates/:gateId/request-changes` takes `APPROVER`, `AUDITOR` or `OWNER`. `POST …/gates/:gateId/approve` and `…/deny` take `APPROVER`, `AUDITOR` or `OWNER`, as Studio's engine approval route does; the gate's own `rolesAllowed` then limits `AUDITOR` to the action classes whose signed rule admits it (by default `SECURITY`, `FINANCIAL`, `DATA_EXPORT` and `IDENTITY`), so under the defaults an auditor cannot approve or deny a `WRITE_*`, `DEPLOY` or policy gate (403 `PRINCIPAL_ROLE_INSUFFICIENT`) but can cast the `AUDITOR` vote that Adapt completion requires. Hold, resume, reopen, tune, members, gate-policy, acknowledge, effect open and retry, releases, and Adapt or Activate completion take `OWNER`. Retire takes `OPERATOR` or `OWNER`, and the router then requires a workspace `OWNER` or the creator of a project that never reached `proposed`.

Vault secret reads are owner-only. Studio log reads require `OPERATOR`, `AUDITOR`, or `OWNER`. Unknown state-changing routes default to `OPERATOR`/`OWNER`, and unsupported methods require `OWNER`; neither case falls back to viewer access.

## Commands
- `amc user init`
- `amc user add --username <name> --role <ROLE>` (with `--until 2027-01-08`: the last day of the account)
- `amc user lend <name> --role approver --until 2027-01-08 --for <absent-name>`, and `amc user lend <name> --end`
- `amc user list`
- `amc user revoke <username>`
- `amc user role set <username> --roles OWNER,APPROVER`
- `amc user verify`

If removing a user leaves just the owner, a script must confirm with `amc user revoke <name> --yes`.

`amc user revoke` also ends the user's sessions and every [lease issued for that user](LEASES.md#leases-issued-for-a-user). Leases that name no one keep working until you revoke them.
