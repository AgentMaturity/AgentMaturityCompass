# CONSOLE

Use Compass Console to work with AMC. Run `amc dashboard open` to open it locally. The [offline report](DASHBOARD.md) remains available for older workflows.

- URL: `http://127.0.0.1:3212/console` (default; the macOS app runs its own console on `http://127.0.0.1:3232/console`, see [Desktop Packages](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/DESKTOP_PACKAGES.md))
- Host binding: localhost only by default
- Password sign-in starts at `/auth/login`. Owners also confirm a code from an authenticator before Studio gives them the `HttpOnly` session cookie.
- Fallback auth: bootstrap admin token for CLI/emergency ops

## Start

```bash
amc up
amc status
```

`amc up` prints Studio, gateway, proxy, and dashboard URLs. When no port was configured, Studio listens on the port this folder used last time while it is free, otherwise 3212, otherwise a free port; it prints the change, and the printed console URL uses the port it bound. In a terminal, "Open the console in my browser" in the `amc` start menu runs `amc up` when AMC is not running, then opens the console.

The menu runs down the left side (on a phone it is a tab bar at the bottom, with **More** for every other page); its foot holds the colour theme (Auto, Light, Dark) and who is signed in. The top bar names the page, shows the workspace status as a dot and two words (press it once for the full status with its details; a problem, a kill switch or a freeze stays in sight; on a page without a status it names the workspace), and a **?** button, "How AMC works", that opens a three-step guide; it does not open by itself. Home asks "What would you like to do?" with three tiles: **Build an agent**, **Run a task** (**Try a demo task** in the demo workspace; it opens Run a task with a sample prompt) and **Check my agent**. Below them: **Waiting for you** (how many approval requests are open for your agent and your agent projects' agents, not only those you may decide; 50 or more reads "50+"), your latest agent project drawn as a route with **Continue**, and your first steps as a route with one button for the next step (**Connect an agent** while that is next). **Other ways in** holds **Watch an agent I already use** (it shows the `amc connect --agent=<agent>` command to run in your terminal; see [Connect](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/CONNECT.md)); everything else is under **More**. A signed-out page shows `Authentication required.` with a Sign in link; the first account comes from `amc user init` below.

## Accounts

When you start a new Studio with `amc up` in a local operator terminal, the terminal prints a private setup code. Enter it on the local sign-in page, choose a username and a password of at least 12 characters, and select **Create owner and sign in**. The code expires after ten minutes. Never paste it in a chat, ticket or URL.

This setup works only on the direct loopback listener. It is unavailable in a hosted workspace, demo, LAN mode or through a configured proxy. An existing account file or signature closes setup. If there is no code, leave Studio running and run `amc user init --username owner` from another terminal in the workspace. Use the pairing instructions below. Ask an existing owner to add other people.

```bash
amc user init --username <owner> [--password-file <path>] [--force]
amc user add --username <name> --role <roles> [--password-file <path>]
amc user password <name> [--password-file <path>]
```

Use the prompts in a terminal. A new password needs at least 12 characters and must differ from the username. To change your own password, type your new password twice, then your current one. To help another user, sign in as an owner with `amc user password <name> --as-user <owner>`. AMC checks the session before saving and ends the affected user's sessions. `amc user init --force` replaces every account and requires a current owner session.

For unattended use, unlock the signing vault with `AMC_VAULT_PASSPHRASE_FILE` or `AMC_VAULT_PASSPHRASE`. Use `--password-file` for the new password. For resets and forced setup, supply `--session-file` with an active local session, or `--current-password-file` with your current password. If you are an owner and use the password route, also supply `--authenticator-file` with a fresh six-digit code. A temporary password-change session can only authorize that operation. Each file must be your own regular file with mode `0600` and at most 4096 bytes. Links are refused. If the operating system cannot prove these permissions, use the terminal prompts. This also applies to `amc host user add`. On Windows, use the prompt because the file mode alone cannot verify the access list. Never put a password or session token in the command line.

### Sign out of a company workspace

**Sign out** on the company dashboard closes the dashboard and each workspace you opened from that sign-in. If you signed in directly on another device or at a workspace sign-in page, sign out there too. After an upgrade, older dashboard cookies may require a new sign-in. Changing someone's role or replacing an owner's authenticator also causes AMC to recheck existing access.

### Protect an owner account

Have a phone or password manager that can generate time-based codes ready. Your team may require its own sign-in service.

1. On first setup, select **Create owner and sign in** after entering your details. If someone created your account earlier, ask the operator for a private setup code. They can run `amc user protect <username>` from the workspace. For a shared host, use `amc host user protect --dir <host-folder> --username <username>`. The host needs its vault passphrase. A fresh host uses that passphrase to create an encrypted vault.
2. Open your authenticator, add an account and scan the square code on the screen. On the same device, choose **Can’t scan?** and enter the setup key in your authenticator.
3. Type the six digits shown for AMC. Save your eight recovery codes separately from your password, check the box and open the workspace.
4. Next time, enter a fresh code. Each code works once. If a code just changed, try the new one. After five wrong attempts, wait at least a minute before trying again. Check that your device sets the time automatically.

Lost your phone? Enter your password and choose **Use a recovery code**. A valid saved code retires your old authenticator and password sessions immediately. Finish linking the replacement and save the new codes. If interrupted, start again with a different unused recovery code. The pairing command only works for an account that has never enrolled. Keep your recovery codes private. AMC cannot show them again.

For an owner at a terminal, `amc approvals login` and `amc user password` prompt for a code after checking your password. A non-interactive operator can supply `--authenticator-file`. Never automate with the permanent setup key. Use scoped service credentials for unattended agent work. The pairing command accepts `--out <new-private-file> --json` on systems with file permissions. JSON contains only file metadata. The private setup code lasts ten minutes.

Clients using the HTTP API must handle `202` with `check: true`. The temporary `amc_owner_check` cookie only completes sign-in. On the same origin, GET `/auth/owner-check` and follow its `link`, `enroll` or `code` step. POST a JSON object there with `ownerSetup`, `oneTimeCode` or `recoveryCode` as appropriate. Treat the pairing response and all cookies as secrets. An enrolled owner can submit a fresh `oneTimeCode` with the original username and password. The host portfolio uses `/host/api/owner-check` and an individual hosted workspace uses `/w/<id>/auth/owner-check`. Each challenge works only on the route that started it. Use HTTPS for remote access.

Authenticator codes help when a password leaks. They can still be phished. An administrator who controls local storage, the process and the signing keys can change the trust boundary. Separate those privileges in production. A signature alone cannot prove who held a device.

## Security Model

- No external CDNs; console assets are local.
- Session cookies are `HttpOnly` + `SameSite=Strict`.
- The local bootstrap token is for initial setup or recovery. It expires after one hour. Keep it away from agents and scripts that run on their behalf. Sign in with your own account for regular work.
- On upgrade, Studio replaces tokens issued before expiry checks were available. Use `amc studio rotate-admin-token` in the workspace to invalidate the old token immediately, even while Studio runs. The command prints the expiry and keeps the secret in `.amc/studio/admin.token`. Use `amc doctor` to check its status.
- The admin token cannot approve: on the approvals and evidence request pages an admin-token session sees a sentence that says to sign in as a user, in place of the approve controls. It can still deny.
- RBAC enforced per endpoint (`OWNER`, `AUDITOR`, `APPROVER`, `OPERATOR`, `VIEWER`, `AGENT`).
- Console never displays provider keys, vault passphrases, or full lease tokens after initial issue.
- Studio records sign-in outcomes and recovery starts in the audit log. Check the actual record before reporting that an action was observed. A missing event leaves an evidence gap.

## Main Views

Every page shows the same menu, and a page reached from another (Assurance from Compass, say) lists its neighbours under
**More pages**; in the folded menu those show as initials ("CG" for Context graph), with the full name as a tooltip.
The page's name in the top bar and its menu entry are the same words. Who is signed in is said once, at
the foot of the menu (with "(view only)" for a viewer). If one request gets no answer while AMC is running, a notice
says just that and offers to reload the page; only when AMC's health check does not answer either does it say "AMC is
not running". On a phone the first five pages are a tab bar at the bottom and **More** opens every other page, with
who is signed in at the top of that sheet. The "Claims on this page" box sits above the page's content, so a result's
label is in sight before the result; Home keeps it under **More**, and My agent, Records, Approvals, Industry Packs,
Live runs and the agent project page keep it under their own content. In host mode (a `/w/<id>/` console) the page shows a note to run the score from a terminal in the workspace folder
in place of **Run the full score** and the baseline run; the view-only demo keeps both buttons, greyed out, with its view-only line.

- `Home`: "What would you like to do?" with three ways in, what waits for you, your latest agent project as a route, and your first steps (see above). Once the agent has chat or run sessions, the newest three show under **Agent sessions** (see Records).
- `Sign in`: one card with the logo, user name, password and **Sign in**; a failed sign-in says why under the card. The pairing code, "No account yet?", the emergency admin token and pairing another device sit in closed sections.
- `Run a task`: asks "What should your agent do?" with one box, a model and tools picker, and three ideas that only fill the box. A task is drawn as a route (your task, working, answer, checked; a request waiting for approval shows as waiting, a task that did not finish as stopped), the conversation as tiles, and an answer with two chips that open their full notices ("Stand-in model", "Correctness not checked"); Answer is ticked only after a turn that completed, and Checked only after a full verification (a partial one reads "Partly checked"). The task's buttons stay in sight; task details, evidence, tool activity, the agent's plan, checks, usage, task settings and your earlier tasks are one click away.
- **My agent** shows the latest score for the selected agent. The picker includes the workspace default and the agents registered in Fleet. Switching agents opens a link specific to that agent. **All agents** opens Fleet. The score includes its trust and evidence labels, integrity, coverage, claim eligibility, levels by area and the first three gaps. Studio hides scores whose seal fails. **Run the full score** names the agent shown on the page.
- **Connections** lists available hook modes separately from installation status and the configured mode. Claude Code, Gemini CLI and Pi offer control and observation. Codex offers observation only. Control for Claude Code and Pi requires one of the listed releases. The last verified event is historical. ACS and DSH are protocol bridges and are omitted from this list. For channel setup, use the command shown for the workspace. Sending a test event requires a verified configuration and an enabled channel.
- `Target levels`: one slider per active diagnostic question with deterministic what-if preview and signed apply; how the sliders work is one click away.
- `Governor`: "What the agent may do here": each kind of action with what the signed Action Policy in force does to it (runs, asks a person first, dry run only, blocked), read through the same verdict the agent's tools apply; it records nothing. What the words mean and the reasons are one click away. On a phone each kind of action is one row.
- **Tools (ToolHub)** lists allowed tools and pending intents.
- `Approvals`: each request as a card: what it is, its path (asked, then its decision in words, then used), the people who decided as initials with their decision, the places still open, who may decide, and Approve, Dry run only and Deny where you may decide. Approve and Dry run only appear for a tool call only when Studio sent the whole call and found nothing secret-shaped in it; otherwise the card links to **See the call to decide**, and one request's page shows **What you are approving** (the tool, the kind of action, the working folder and the call itself) or says in words why it is decided at the terminal instead. An agent project's own requests keep their project rules. An empty inbox offers **Show decided requests**. **Waiting** and **All** switch the list; search and filters, and each request's details, are one click away.
- `Records`: what AMC recorded about the agent: **Run the full score** (it scores the agent the page shows), counts, the eight parts as tiles with their state in words, and every kind of record (with its count) one click away. The "Signature limits" chip says what a signature shows. **Agent sessions** lists the agent's newest chats and runs (sealed or open, turns and actions; what each did is one click away) with **Export for auditor** and **Readable page** for an auditor or an owner; an auditor checks the export with `amc-verify`, without AMC.
- `Industry Packs`: "Pick your field": the seven stations as tiles (and All); picking one shows its packs as cards with Open; the "AI-drafted, not legal advice" chip opens the full notice. An open pack asks one question at a time with **Score** always in reach; what the pack is for, its rules and how scoring works are one click away.
- `Live runs`: runs of connected agents as cards with their state in words, then **Agent sessions** as on Records. The counters at the top count both: runs recorded by connected agents, and agent sessions from console tasks and terminal chats, read from the same list as Agent sessions. A session that has not been closed and sealed counts as open (it may be working or idle), a sealed one as finished, and a session whose record cannot be read under its own figure. When there are more than 50 sessions, the open and finished figures say they cover the newest 50. If the sessions list cannot be read, the page says so and counts only the runs; tool-call numbers, latest events, the table and recording a run by hand are one click away. To create a manual record, enter a new run name for that agent. AMC refuses a name already in use without changing the existing run.
- `Users`: owner-managed user/role administration.
- **Workspace settings** links to users for owners, trust, connections, maintenance, budgets and leases.
- **Leases** shows the revocation list signature and the number of revoked leases. If AMC cannot verify the list, it disables **Review access**. Once the list verifies, an owner can [grant temporary text access](LEASES.md) to one model through the gateway. Check the server address, model, duration and limits. Keep the ID to revoke the lease. Clearing the token from the page leaves access active until revocation or expiry.
- **Budgets** shows the JSON configuration. An owner can edit daily and per-minute limits in the form or edit and apply the complete JSON. Usage is marked unknown when unavailable.
- **Drift** lets an owner or operator run a drift check and see the result.
- `Benchmarks`: imported ecosystem benchmarks, percentiles, scatter/heatmap.
- `Transparency`: append-only issuance log + client-side seal verification.
- `Policy packs`: list/diff/apply signed golden configs by archetype+risk.

## Role restrictions

Studio greys out write actions that require another role. Run a task, Build pack, Run compare and Refresh binder cache require an operator or owner. Publishing benchmarks and exporting binders require an owner. Building a review packet requires an auditor or owner. The server checks the current role again on every request.

Viewers can still read the unsigned Monitoring report, refresh a binder view and filter the approvals inbox. If Studio refuses a first task submission for lack of a role, the draft stays in place. A refused retry cannot settle an earlier submission whose response was lost. Refresh status to check that submission.

## Device Access

- Phone/tablet/desktop access is supported.
- Use local network routing only when intentionally exposing Studio; keep localhost default for safest operation.
- Pairing QR should contain URL only, never admin token.
