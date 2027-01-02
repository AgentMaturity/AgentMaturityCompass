# Run AMC for a firm

One person can try AMC on a laptop. For a team you need accounts, common rules, copies and a computer that stays on. Take the steps in this order.

## 1. Choose where it runs

| | Good for |
| --- | --- |
| Each person's own computer | A trial, or people who work alone |
| One computer or server of the firm | A team that shares agents, approvals and records |

Nobody offers AMC as a hosted service. You run it yourself. [Deployment options](DEPLOYMENT_OPTIONS.md) compares the ways, and [Deployment](DEPLOYMENT.md) has the settings for a server.

The records need a disk of the computer itself. A shared network drive does not work.

## 2. Let it through your network

AMC takes `HTTPS_PROXY` and `NO_PROXY` from the shell. An owner can also set the proxy and the certificate of the firm in **Settings**, **This computer**, **Company network**. **Try it** tests the way. [AMC in the network of a company](COMPANY_NETWORK.md) has the details.

Does your firm run its own server for AI? AMC can ask that server instead of an AI company:

```sh
amc models address anthropic https://ai.example.org/claude --key FIRM_AI_API_KEY --yes
```

[A server of your firm](STUDIO.md#a-server-of-your-firm-instead-of-an-ai-company) says which servers work.

## 3. Give everybody an account

Open the menu under your initials and choose **People and roles**. Press **Invite someone** and choose a role.

| Role | May |
| --- | --- |
| Owner | change rules, people and keys |
| Approver | say yes or no to a step |
| Auditor | check records and agree to rules |
| Operator | start work and tests |
| Viewer | read |

Under **Rules for signing in** an owner sets how long a sign-in lasts and who needs a second step from a phone app. For the sign-in of your firm, see [single sign-on](SSO_OIDC.md).

## 4. Set the rules

- **House rules**: limits for a day, who has to say yes, which AIs may be asked.
- **Policy packs** on the same page: a ready set of rules.
- A signed file on each computer that no folder can loosen: [managed policy](MANAGED_POLICY.md), on Mac and Linux.

[Give an AI rules](GIVE_RULES.md) explains the rules of a folder.

## 5. Keep copies

Open **Settings**, **Records and copies**, and press **Make a copy**. **Copies by themselves** makes one every day or week while AMC runs. Try to open a copy before you need it, and keep one on another computer.

```sh
amc backup create
amc backup list
```

[Backups](BACKUPS.md) says what a copy holds and how you get it back.

## 6. Know what to do when something goes wrong

- Stop all work: **Stop every agent** in the menu under your initials.
- Find the fault: `amc doctor`.
- [When AMC does not answer](runbooks/amc-service-down.md) and [when records are damaged](runbooks/evidence-corruption.md)

## What AMC does not have

- No service that somebody else runs for you.
- No finished tests of its cloud set-ups. They are described, not qualified.
- No certificate. AMC maps its records to frameworks. Your own people or an auditor decide whether you meet one.

## Read on

- [Security and deployment](SECURITY_DEPLOYMENT.md)
- [Roles and sign-in](RBAC.md)
- [Enterprise guide](ENTERPRISE.md)
- [Requests from people about their data](SUBJECT_RIGHTS.md)
- [Show an auditor](SHOW_AN_AUDITOR.md)
