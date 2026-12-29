# AMC in your browser

## Start

**On your own computer.** Type `amc up` in an empty folder and open the link that it prints. It leads to Chat in your browser. From home, AMC usually saves work in `~/AMC`. Below a folder that has AMC already, it asks whether to work there. Try a fictional question first. To keep your work under your name, run `amc account` in the same workspace. Open the private link, choose a name and password, then press **Go on**.

In the [Mac preview](DESKTOP_PACKAGES.md#try-a-local-apple-silicon-preview), choose **Keep my work**, then **Make an account**.

**Joining a team.** Use the address your team gave you and your workspace sign-in. If an owner invited you or reset your password, [choose a password of your own](RBAC.md#a-password-of-your-own-at-the-first-sign-in) before approving work. For a company sign-in, follow your company’s instructions.

## Six places

| Open | What to do there |
| --- | --- |
| **Home** | See what needs you. Choose **See an agent at work** for a sample or **Give an agent a job** to start a project. **More** holds **Check my agent**, **Watch an agent I already use** and **How AMC works**. |
| **Chat** | Ask an AI. Check where your words go before you send. Select **Recorded** under an answer to open its record. |
| **Agents** | Open one agent to see its job, rules, latest work and score. |
| **Approvals** | Start in **For you**. Read the action before you answer. Find earlier answers in **Decided**. |
| **Evidence** | Find a record and check who reported it. An owner can **Make a case file**. |
| **Connections** | Choose an AI, [watch Claude Code or Codex](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/PAIRING.md#watch-claude-code-or-codex), set up tools or send messages to Slack, Teams or a web address. |

## Your picture and settings

Choose **You and your settings** beside **Find**. Under **Look**, choose **Light**, **Dark** or **Auto** to follow your computer. Under **Detail**, **Simple** shows the basics. **Pro** adds tables, files and commands.

The menu shows your name, your roles and the name of the folder where AMC works. The bar shows the folder too, unless it is the usual one, `~/AMC`. Open **Your profile**, **About you**, **What leaves this computer**, **Skills**, **Bring your things**, **People and roles**, **House rules**, **Folders**, **Settings** or **All tools**. **Help** opens the guide of the page in front of you, how AMC works in four steps, the words of AMC, what is new and the way to report a fault. Choose **Lock AMC** when you leave your desk for a while: [your password opens it again](RBAC.md#stay-signed-in-and-lock-amc). Choose **Sign out** when you finish.

Before you share your screen, open the same menu and choose **I am showing my screen**, or type "screen" in **Find**. For one hour the pages of this browser show `[name]` in place of your name, of mail addresses and of the workspace, and `~` in place of a home folder. The names of your chats and projects are covered too, because the name of a patient or a client can stand in them. This holds for the list of chats, for **Home** and **Find**, and for the title of the window. On **People and roles**, AMC also covers the names people use to sign in and sign records. It covers them in the messages at the top of a page too. A field with such a word shows dots. The bar says until when. A press there ends it, and every open tab follows.

While names are covered nobody can answer a question or change anything, because nobody could read what the yes is for. You can still start a chat without a folder, write in an open one, search and sort your chats, stop an answer, stop agents, change your own settings, and sign in or out. Look before you share. Other people’s names can still appear in **Evidence** and elsewhere. Open chats, files, pictures, agent names and the address line stay visible. The cover leaves the terminal and other programs as they are. In the covered list each chat still shows its AI and its time. A search still finds a chat by its name or its words, but the line that it found does not show. The pages about traces show true names, but they send no answer either until you uncover. What you copy with a button in a chat has the true words. No record changes.

## Which AIs may answer

When a signed list limits which AIs may answer, it applies to Chat, `amc ask` and `amc review`. An owner can include [an AI at its own address](NATIVE_PROVIDERS.md#an-ai-at-its-own-address). If it moves to another server, port or path, Chat and **Connections** offer **Open House rules**. Check the new address in **Connections** first. An AI on this computer can move to another port without a new list.

**For a team plan.** After sign-off, the box on the plan asks **Switch these rules on?** Choose **Answer three questions**, then check the place and each AI on the paper before you ask the others. The list of AIs counts for every chat and agent as soon as you save it.

Open **House rules → AIs that may be asked** to see the list. Choose **Change** as a local owner. To renew the list, check where the AI now answers and give the reason and reviewer when asked. Removing an AI takes effect immediately and ends any request about the old list. With a plan on, adding an AI or changing its address, place, reason or reviewer needs at least two other people to say yes. Choose **I checked this. Ask them**. They read the list in **Approvals**. It names the address of an AI where that is not the usual one, and after a move the earlier address too. An owner then chooses **Use the new list** under **House rules**. Without an active plan, one owner decides. A vote to switch on a plan holds its settings. An AI marked **Not allowed by the rules here** cannot be picked. A refused chat sends nothing. Once the new list takes effect, open the list of AIs again. A connection still needs its own key or local program.

## Stop work

- In Chat, **Stop** asks AMC to end the current answer.
- For one registered agent, an owner opens **Agents**, chooses the agent and presses **Stop it**. Picking a reason stops changes immediately. Reading can continue. Review the stops before choosing **Let it work again**.
- For the workspace, an owner opens the picture menu and chooses **Stop every agent**. Give a reason and press **Stop every agent** on that page. This also stops new chat requests. **Open work again** leaves individual stops in place.

An action already running may finish. Close programs AMC only watches where they run. [Check what stopped](FLEET.md#freeze-an-agent-now).

## Keyboard

Press **Command+K** on Mac or **Ctrl+K** elsewhere to open Find. Type a word: a page, the name of a chat or an agent, a setting, a word of your field such as "refund", or something to do, such as "new chat" or "dark". A question works too: "who can see this", "how much does it cost", "forgot my password". Move with **↑** or **↓** and press **Enter**. **Escape** closes Find. The search runs in the page, so what you type is not sent. Only the last row, **Look for “…” in all your chats**, looks through what you asked and what the AI answered. It asks your own AMC, and no AI gets your words. No row says yes for you. **Tab** and **Shift+Tab** move between controls.

In Chat, **Enter** sends and **Shift+Enter** starts a line. Under **Settings**, **Keyboard** you can let Enter send only a text of one line, or let it always start a new line. Then **Command+Enter** or **Ctrl+Enter** sends, and the line under the field says so. A word that you are still composing is never sent. Under Pro, **Mark spelling mistakes** switches the marks of your browser in that field on or off (`keys.spelling`).

While an answer is being written, **Enter** keeps your message until the answer is complete. **Command+Enter** or **Ctrl+Enter** sends it into the running work of a chat with a folder. When Command or Ctrl with Enter sends already, add **Shift** for that. **↑** in an empty message brings back your earlier questions. **/** in an empty message opens the list of what the chat can do, and **@** opens the files of the folder.

**Command+/** or **Ctrl+/** shows all shortcuts. They are also under your picture, **Help**, **Keyboard shortcuts**. A shortcut that belongs to another page is grey there and names the page.

| What | On a Mac | Elsewhere |
| --- | --- | --- |
| New chat | Command+Shift+O, in the Mac app Command+N | Ctrl+Shift+O |
| Settings | Command+, | Ctrl+, |
| Stop the answer | Escape | Escape |
| Copy the last answer | Command+Shift+C | Ctrl+Shift+C |
| Choose the AI | Command+Shift+I | Ctrl+Alt+I |
| Choose how hard the AI thinks | Command+Shift+E | Ctrl+Alt+E |
| Next way of working, in the message box | Shift+Tab | Shift+Tab |
| Find words in this chat | Command+F in the Mac app | No key |
| Show or hide the steps of the last answer | Control+O | Ctrl+Alt+O |
| Next chat | Command+Shift+. | Ctrl+Shift+. |
| Chat before | Command+Shift+, | Ctrl+Shift+, |
| Next chat that waits for you | Command+Option+A | Ctrl+Alt+A |
| Show or hide the list of chats | Command+B | Ctrl+B |

You can give each action other keys, or none: open **Settings**, **Keyboard**, **Shortcuts** with Pro, or press **Change shortcuts** in the list of all shortcuts. Press **Change**, then the keys. Your keys need Command, Ctrl or Alt, so that a letter alone still writes a letter. AMC refuses keys that your browser keeps, such as Command+W, and the ones for copying and pasting. When another action has the keys already, AMC names it, and **Use it here** moves them. Then the other action has no key.

In a terminal, one command writes the whole list: `amc settings set keys.own new-chat=mod+shift+y copy-answer=`. `mod` is Command on a Mac and Ctrl elsewhere, `alt` is Option on a Mac, and nothing after `=` means no key. The names stand beside the actions on the settings page. A name that AMC does not know, or keys that it refuses on the page, change nothing.

A shortcut presses the same button that you can press. Where that button is missing or switched off, nothing happens. No shortcut says yes to a request. A yes needs your eyes.

## Notices

The title of the tab says what waits: **(2) Chat · AMC** means that two things need you, and **• Chat · AMC** that an answer got ready while you looked at something else.

AMC can also show a notice of your browser. Open **Settings**, **Sounds and messages** and press **Allow**. AMC asks once in Chat too, after a long answer that came while you were away. Choose there whether AMC tells you that an answer is ready (never, when you are away, or always) and that an agent needs you. The choice for answers counts for [a command in the background](AGENT_LOOP_CONTINUITY.md#commands-that-run-on-in-the-background) that ended too. A press on a notice opens the chat or the requests. No notice can say yes.

The Mac app shows notices too, also while its window is closed. With an account it follows the same choices: what AMC tells you, the names, the sound, the quiet hours and the news during long work. Open **Settings**, **Sounds and messages** in the app and press **Allow** once. Without an account you choose in the menu **AMC**, **Notices**. The app has no notice for a command in the background that ended. The chat shows it.

You can leave the chat while the AI answers. Every page of AMC looks after your last 20 running chats in that browser. When you work on another page of AMC, a short note there says that the answer is ready. When you are away, the notice comes. This counts for chats that you began in this browser, also with Codex. AMC looks every 30 seconds.

- **A sound with each notice** (Pro) is off at first. Your computer makes the sound, so its volume and its silent mode count.
- **Quiet hours** hold notices back, for example from 22:00 to 07:00. The number in the title of the tab goes on. Afterwards one notice says how many there were: "While it was quiet: 3 things." When somebody stops every agent, AMC tells you at once, as long as **Tell me when an agent needs me** is on. A request that nobody answers in time ends without a yes. In a terminal: `amc settings set messages.quiet 22:00-07:00`.
- **News during long work** (Pro) is off at first. It tells you every 10, 30 or 60 minutes how long the AI works and how many steps it took: "Still working after 30 minutes, 14 steps: 5 reads, 3 changes." It comes only while no page of AMC is in front, and not in quiet hours. The steps of Codex are not counted. In a terminal: `amc settings set messages.progress 30m`.

A page of AMC must stay open in that browser. With no page open, no notice comes. News in Slack, in Teams or at a web address comes without a page, while AMC runs: [News about the work of one person](CONNECTORS.md#news-about-the-work-of-one-person). A window in the back looks every 30 seconds, and a browser can stretch that to a minute. Your own browser makes the notice, so it goes through no other service. Browsers allow notices only on this computer or over https.

A notice never holds what you wrote or what the AI answered. With **Show the name of the chat** (Pro) it has the name that you gave the chat. A chat without such a name is called "A chat". While **I am showing my screen** is on in that browser or in the Mac app, no name stands in a notice.

## The page AMC opens with

AMC opens a new chat. What waits for you stands as one line above the big question. Under **Settings**, **This computer** you can choose another page: the last chat, Home, Approvals, or the page you left. It counts when you open the address without a page name, when you sign in, and when you open the link that the terminal prints. The example, and somebody whose role cannot ask an AI, begin with Home until they choose. For "The page I left" the browser keeps only the name of the page.

A press on Home is always Home, and a link that names a page opens that page. Approvals needs an account. Without one, AMC opens Home instead. In a terminal: `amc settings set start.page last-chat`.

## Since you were here

When you come back after more than four hours, Home tells you in a few lines what happened: answers that are ready, requests that ran out of time, what agents changed and what was refused, and a score that moved. Each line opens the place it was counted from. AMC counts these numbers from the records. No AI writes them, and no words of a chat stand there. Answers of Codex are not counted. **Got it** puts the lines away.

Your browser keeps the time of your last key press or pointer move in AMC, and nothing else. You need an account for these lines. When AMC could not read every record, it says so.

## A tip on Home

When nothing needs you, one line at the end of Home names something small that you can use, such as "Cmd+/ shows all shortcuts." The day chooses it, and AMC keeps no list of the tips you saw. **No more tips** ends them. Under **Settings**, **Look and reading** you can switch them on again with Pro. In a terminal: `amc settings set start.tips off`.

## Reference

In a workspace, `amc up` starts AMC and prints the address. Use `amc status` to check it and `amc down` to stop it. To open Home, use `amc dashboard open`. The [offline report](DASHBOARD.md) is separate.

## Accounts

If `~/AMC` holds other work, AMC uses `~/AMC-workspace` when you start from home. In an empty folder it starts there. You can start a local chat without an account.

`amc up` prints a private link for chat. It works once for ten minutes. Opening it leaves an existing full sign-in in place. A chat session lasts up to eight hours. A new chat link or restarting Studio ends the previous chat session. Before you create an account you can connect an AI. Only the same session can replace or remove a key it saved. For other saved keys, sign in as an owner.

To keep your work under your name, run `amc account`. When AMC does not run in the folder, it asks whether it should start. Use this separate link within ten minutes. Choose a username and a password of at least 12 characters and select **Go on**. Pair your authenticator and save your recovery codes. If interrupted after making the account, run `amc account` again to finish pairing. Keep both links private.

This setup works only on the direct loopback listener. It is unavailable in a hosted workspace, demo, LAN mode or through a configured proxy. A named account closes first setup. Regulated workspaces require named sign-in. For manual setup, leave Studio running and run `amc user init --username owner` from another terminal in the workspace. Use the pairing instructions below. Ask an existing owner to add other people.

```bash
amc user init --username <owner> [--password-file <path>] [--force]
amc user add --username <name> --role <roles> [--password-file <path>]
amc user password <name> [--password-file <path>]
amc user password <name> --spare-code
```

**In the browser:** open **Your profile** and press **Change it** beside **Your password**. Type the password you have now and the new one twice. An owner types the six numbers from the phone too. All your other sign-ins end and this window stays open. From another device this works only through an encrypted address (`https://`). After five wrong tries AMC waits 15 minutes. The signed record says that the password changed, never the password. On a shared host the login belongs to the host.

In a terminal, use the prompts. A new password needs at least 12 characters and must differ from the username. To change your own password, type your new password twice, then your current one. If you do not know it any more, read [Forgot your password?](#forgot-your-password). To help another user, sign in as an owner with `amc user password <name> --as-user <owner>`. AMC checks the session before saving and ends the affected user's sessions. `amc user init --force` replaces every account and requires a current owner session.

For unattended use, open the signing vault with `AMC_VAULT_PASSPHRASE_FILE` or `AMC_VAULT_PASSPHRASE`. Use `--password-file` for the new password. For resets and forced setup, supply `--session-file` with an active local session, or `--current-password-file` with your current password. If you are an owner and use the password route, also supply `--authenticator-file` with a fresh six-digit code. A temporary password-change session can only authorize that operation. `--spare-code` has no unattended form: a person types the code. Each file must be your own regular file with mode `0600` and at most 4096 bytes. Links are refused. If the operating system cannot verify these permissions, use the terminal prompts. This also applies to `amc host user add`. On Windows, use the prompt because the file mode alone cannot verify the access list. Never put a password or session token in the command line.

### Names and sign-ins

An owner can include your full name when adding your account. If it is blank, you can set it once through `POST /users/full-name`. Check the spelling first. AMC uses it on signatures. Choose a name different from anyone else's full name or sign-in name.

When signed in to a workspace, `GET /auth/sessions` lists your sign-ins by start and expiry time, with the browser and where it ran: "Chrome on this computer", "Safari on another computer". AMC keeps these words beside the sign-in and never a network address. The one you are using has `here: true`. Send a listed `id` to `POST /auth/logout` to end that sign-in. Send `{"everywhere":true}` to end the others and stay signed in here. `amc account --sign-out` in the terminal ends all of them, in every browser. Each folder has a sign-in of its own, so you can have two projects open in one browser. This leaves separate company dashboard sign-ins and API keys in place.

### Change a house rule

Open **House rules** from your picture. Press a daily number to change [limits](BUDGETS.md). Under **Who must say yes**, select an action, choose **Preview change** and review the differences before **Save this rule**. **See who decides what** opens [People and roles](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/PAIRING.md#people-and-programs).

Read `GET /api/v1/console/house-rules` to check which files AMC could verify. When saving limits, send the `digest` from the original `GET /budgets` as `expectedDigest` alongside the edited `config` to `POST /budgets/apply`. If someone else saved first, open the limits again and review their changes before editing.

Owners can preview one approval rule through `POST /api/v1/policy/approval/edit`. Check the old and new values and read any warnings. To save, repeat the request with the preview's `previewDigest` as `confirmDigest`. A weaker rule also needs `confirmWeaker: true`. AMC refuses changes that would take a two-person rule down to one. In agent mode it refuses the preview and the save.

### Sign out of a company workspace

**Sign out** on the company dashboard closes the dashboard and each workspace you opened from that sign-in. If you signed in directly on another device or at a workspace sign-in page, sign out there too. After an upgrade, older dashboard cookies may require a new sign-in. Changing someone's role or replacing an owner's authenticator also causes AMC to recheck existing access.

### Protect an owner account

Have a phone or password manager that can generate time-based codes ready. Your team may require its own sign-in service.

1. On first setup, select **Go on** after entering your details. If someone created your account earlier, ask the operator for a private setup code. They can run `amc user protect <username>` from the workspace. For a shared host, use `amc host user protect --dir <host-folder> --username <username>`. The host needs its vault passphrase. A fresh host uses that passphrase to create an encrypted vault.
2. Open your authenticator, add an account and scan the square code on the screen. On the same device, choose **Can’t scan?** and enter the setup key in your authenticator.
3. Type the six digits shown for AMC. Save your eight recovery codes separately from your password, check the box and open the workspace. Each one links a new phone, or [sets a new password](#forgot-your-password) in a terminal on the computer that keeps this workspace.
4. Next time, enter a fresh code. Each code works once. If a code just changed, try the new one. After five wrong attempts, wait at least a minute before trying again. Check that your device sets the time automatically.

Lost your phone? Enter your password and choose **Use a recovery code**. A valid saved code retires your old authenticator and password sessions immediately. Finish linking the replacement and save the new codes. If interrupted, start again with a different unused recovery code. The pairing command only works for an account that has never enrolled. Keep your recovery codes private. AMC cannot show them again. The way to eight new codes is to link your phone again with one old code: sign in, choose **Use a recovery code** and scan the new square code. That makes the old list useless.

Finish sign-in in one tab. If you change accounts before entering the code, reopen sign-in for the account you want. Local Studio checks the previous tracked session. The company dashboard and hosted workspace check the session cookies that the browser sends to that page. A changed browser session ends the older challenge before AMC accepts a code.

For an owner at a terminal, `amc approvals login` and `amc user password` prompt for a code after checking your password. A non-interactive operator can supply `--authenticator-file`. Never automate with the permanent setup key. Use scoped service credentials for unattended agent work. The pairing command accepts `--out <new-private-file> --json` on systems with file permissions. JSON contains only file metadata. The private setup code lasts ten minutes.

Clients using the HTTP API must handle `202` with `check: true`. The temporary `amc_owner_check` cookie only completes sign-in. On the same origin, GET `/auth/owner-check` and follow its `link`, `enroll` or `code` step. POST a JSON object there with `ownerSetup`, `oneTimeCode` or `recoveryCode` as appropriate. Treat the pairing response and all cookies as secrets. An enrolled owner can submit a fresh `oneTimeCode` with the original username and password. The host portfolio uses `/host/api/owner-check` and an individual hosted workspace uses `/w/<id>/auth/owner-check`. Each challenge works only on the route that started it. Use HTTPS for remote access.

Authenticator codes help when a password leaks. They can still be phished. An administrator who controls local storage, the process and the signing keys can change the trust boundary. Separate those privileges in production. A signature alone cannot tell you who held a device.

### Forgot your password?

The sign-in page has these ways too. Press **Forgot your password?** there. **Copy the line** copies the command with your name in it. Signed in, press **Find** and type "forgot my password".

1. **Ask an owner of the workspace.** They open **People and roles** (Users), press **New password** beside your name and copy the suggested password or type another. They enter the next code from their own phone and tell you the password in person. In the workspace folder `amc user password <you> --as-user <owner>` does the same. Every sign-in of yours ends. They know that password, so AMC asks you for [one of your own](RBAC.md#a-password-of-your-own-at-the-first-sign-in) at the next sign-in. If you are not an owner and your phone and codes are gone, an owner can also [take your second step off](RBAC.md#a-second-step-at-the-sign-in). Nobody can do that for an owner. If you are an owner whose phone and codes are gone too, they add a new account for you under another name and switch the old one off. On a shared host the login belongs to the host, so ask its administrator.
2. **Use a spare code.** This way is for an owner who linked a phone. The eight recovery codes that you saved then are your spare codes. On the computer that keeps the workspace, open a terminal in its folder and run `amc user password <you> --spare-code`. AMC opens the vault first, with the saved passphrase after your yes or with the one you type. Then it asks for one code and for a new password.
3. **Neither.** While the vault opens on that computer, `amc user add --username <new name> --role OWNER` and `amc user protect <new name>` make a new owner there. If the vault does not open and no other owner can sign in, there is no way back into the workspace. Start a new one in a new folder. Keep the old folder: its records can still be checked, but AMC cannot add to them or open what it stored encrypted.

With a spare code, only the password changes. The used code leaves the list and every sign-in of the account ends. The linked phone, the roles, the signing keys and the vault passphrase stay as they are, and AMC still asks for the six digits from your phone. If it is gone, choose **Use a recovery code** there; that takes a second code. Before it takes the last code, AMC says what follows and waits for your yes.

**What the others see.** When a spare code or somebody else sets a password, that person and every owner read about it at the top of the next page they open: when, how, and what to do if it was not expected. Every owner reads the same way that somebody made or removed an owner in a terminal. The notice stays until the reader presses **I have read it**. It is part of the signed list of accounts, so it is saved with the change itself.

**You do not know who it was?** Whoever did it can open the vault on that computer, so a new password alone does not stop them.

1. Run `amc vault passphrase` in the workspace folder there. It also forgets a saved passphrase.
2. Run `amc down`, then `amc up`. An AMC that keeps running cannot open the vault any more. Can somebody else use your account of that computer? Then say no when AMC offers to remember the new passphrase. The Mac app starts only when it is remembered.
3. Sign in, choose **Use a recovery code** and link your phone again. You get eight new codes.
4. Set a new password. In **People and roles**, look for owners that you do not know.

[When to rotate](VAULT.md#when-to-rotate) says what else to change.

No page and no route takes a spare code for a password. AMC refuses without a terminal, inside a coding agent, in agent mode, inside `amc shell`, in a folder that belongs to another account of the computer, and with `AMC_NO_SIGN=1`. After ten wrong codes in 15 minutes it takes no more until that time is over, also after a restart. After five in a row it waits a minute. AMC records each try before it asks for the code, and what came of it (`PASSWORD_RESET` in the ledger, `HUMAN_PASSWORD_RESET` in `.amc/studio/audit/human.log`). If it cannot record, it does not ask. No code is ever recorded. AMC signs its records with keys from the vault, so a try with a closed vault is refused and leaves no record: for example by a program that does not have the vault passphrase.

Five things to know:

- Somebody with one of your codes, that computer and its open vault can take over the whole account, without your phone. Lists saved before this version open this way too, so keep yours where nobody else can read it.
- The codes work only where `.amc/studio/operator-factors` is. A copy of the workspace from git does not hold that folder.
- Type a code only when AMC asks for it. Behind the command it stays in the history of the terminal, so AMC refuses it there. It still works: link your phone again.
- A backup brings used codes back. After you restore `.amc/studio/operator-factors`, link your phone again.
- The Mac app has its own steps: see [How the app signs you in](DESKTOP_PACKAGES.md#how-the-app-signs-you-in).

## Security Model

- The console serves its assets locally.
- Session cookies are `HttpOnly` + `SameSite=Strict`.
- The local bootstrap token is for initial setup or recovery. It expires after one hour. Keep it away from agents and scripts that run on their behalf. Sign in with your own account for regular work.
- On upgrade, Studio replaces tokens issued before expiry checks were available. Use `amc studio rotate-admin-token` in the workspace to invalidate the old token immediately, even while Studio runs. The command prints the expiry and keeps the secret in `.amc/studio/admin.token`. Use `amc doctor` to check its status.
- Use a personal account to approve a request. An admin token can deny a request but cannot approve it.
- RBAC enforced per endpoint (`OWNER`, `AUDITOR`, `APPROVER`, `OPERATOR`, `VIEWER`, `AGENT`).
- Console never displays provider keys, vault passphrases, or full pass tokens after initial issue.
- Studio records sign-in outcomes and recovery starts in the audit log. Check the actual record before reporting that an action was observed. A missing event leaves an evidence gap.

## Main Views

These names and controls are for a local workspace. What you can change depends on your role and the rules in force. **Claims on this page** explains the evidence behind a result. The hosted console directs you to the workspace terminal to run a score. The view-only demo disables changes.

- **Home** shows what needs your decision and what is waiting for someone else. Choose **See an agent at work** for North Clinic if you are an owner on this computer. Everyone else sees a prepared chat. Under **More**, choose **Check my agent** for its next step, **Try a guided example** for industry packs or **Workspace setup and score** to check the baseline.
  - The example you open with `amc up --demo` has made-up data and no account. Chat gives made-up answers at once. A page that needs your own AMC says what will stand there. Choose **Use AMC for real** for the next step.
- **North Clinic, an example** uses made-up data. No AI ran. An owner signed in on this computer can give a reason and choose **Let it go on**. Read the letter, then choose **Yes, write it** or **No**. After a yes, choose **Save the file**. Send the check code separately so the reader can spot a replacement. If a step fails, choose **Try again**, then **Start again** or **Remove the example**. Remove it before restarting Studio. Downloads stay on your computer.
- **Chat** asks **What do you need?** Write, or take an idea such as **Plan my week**. AMC shows live words when available. When no AI is connected yet, **Which AI should answer?** opens after you send. Paste a key, use an AI on this computer, connect OpenRouter, continue with ChatGPT where AMC offers it, or look first with made-up answers. AMC sends the waiting words when you connect an AI. An AI on this computer can answer at another address than usual: choose **Type its address**. That address counts for everybody in the folder, so an owner signs it. Until your first chat, the page says where AMC runs and who gets your words. The line below the message bar says where your words go. Before the first answer it also says what an answer costs: nothing for an AI on this computer, your ChatGPT plan, about how much for a long answer where AMC's dated price list has that AI, or that you pay the company.
  - The buttons under the message box show whole words in one row. When a long name of an AI needs the room, three dots called **More** hold what the AI may use, how it works and AMC's own tools.
  - A chat that is open in two windows of one browser stays the same in both. Your question, the answer and your yes appear in the other window too.
  - A chat with a folder rests when AMC was closed. Write your next message and send it. AMC checks the record of the chat first, then the message goes out.
  - A chat closed for good takes no more messages. It says **This chat is finished** and offers a new one. Its words and its record stay.
  - On a Mac, sign in to AMC with a local account and choose **Codex** under **Programs that work by themselves** if available. Read what Codex can do with your computer rights before pressing **Ask Codex**, then sign in through Codex if needed. Codex starts a new chat. It gets your questions and finished answers from the Codex chat and uses its own plan or key, while AMC records the exchange and shows the finished answer without a price.
  - Under a finished answer, an owner can choose **Keep this as a skill** beside **Copy**. A numbered list of steps gets a field for each step. Every other answer, such as a letter, stays in one piece: mark what changes each time and press **Add a blank**. Review the words and **The exact file**, then choose **Review and keep**. Enter your password and choose **Keep and accept**. Made-up answers, trials and queued tasks do not offer this shortcut.
  - Under an answer stand the AI, the time and cost when AMC knows them, and **Recorded**, which opens the record. **Shorter**, **Simpler** and **As steps** ask for the answer in another form. Use **More** to open an answer as a page to print or save. In a chat with only words you can also start a new chat from it. With **Only this chat**, you can ask a second AI and compare answers side by side. **More**, **Ask another AI**, **The same AI, thinking harder** asks the same AI once more at the next level of thinking. AMC says before that it costs about as much again, or more. For some AIs a new chat can answer sooner for more money: the button with the sliders, Pro, **Faster, for more money**.
  - In **More**, choose **Let an agent do this** to edit what you wrote as a job. Folder and skill notes give no access. **Make the plan** opens the plan beside the chat.
  - When an AI fails, AMC may suggest the next AI in your order. Read where your messages and finished answers will go. Only a press sends the question, unless you ticked that company in **Settings**, **AIs and thinking**, "When my AI does not answer, go on with". Then the next AI answers by itself, and the chat says so. When the AI company named a time, "Go on when it is free again" sends the question once more at that time. Leave the chat open until then.
  - Another AI can go on in the middle of a chat without a helper. AMC asks first when a chat that stayed on this computer would go to a company.
  - Choose **Only this chat**, **The web** or **A folder** before sending. You can switch the web on or off later in a chat with only words: AMC goes on in a copy with your next message. A chat keeps what it began with. In a chat without a folder, **A folder** opens a new chat that has it and takes your words along, or your last question when the box is empty. AMC remembers in this browser whether you chose the folder last, for each folder and agent, and the next new chat begins the same way. A chat that began without a folder never gets one. Use **Start a new chat** to leave a folder. The setting **New chats may look things up on the web** makes the web your usual choice. If a different AI cannot search, AMC tells you before you send. An owner lets every AI search on **Connections**, under **Web search**: Claude or OpenAI then searches with your saved key. AMC asks before each search and says who gets the words.
  - **The web** lets the AI company search up to three times per answer. Check the price shown for your AI. AMC shows the pages the company reports and keeps the list. Small numbers open the cited pages in a new tab. **Show all** reveals other pages. Pro shows the search count and search cost separately from the cost of the answer. Check the sources before relying on them. An AI does not always look something up when you ask for it. Then a line under the answer says "This AI did not look on the web." An owner finds the way to choose a web search beside it.
  - In a chat with a folder, type `/goal` and what should be true at the end, for example `/goal all tests pass`. The AI then works in rounds until the checks of the folder pass, as often as you allow. After an answer whose checks failed, **Let the AI repair it until the checks pass** does the same with one press. [How a goal works](HELPERS.md#work-towards-a-goal-in-a-chat)
  - Press **+** and choose **Research a question** for a longer search, on the web or in the files of your folder. The AI writes a plan of a few parts. Change the lines, then press **Start the research**. AMC asks one part after the other in the same chat and then asks for a report. The small numbers in the report open the pages, or name the files, that the parts used. AMC checks that a number stands on the list of sources. It does not check that the page says what the sentence says. Below the report stand the sentences without a source. **Save the report** keeps it with its list. Each part is one answer, with the cost of an answer and its searches. The plan waits in its place when you ask something else first. In a private chat the research stays private and can only look on the web. Keep the chat open: after **Stop**, a fault or a reload AMC waits for **Go on with the research**. When a limit of yours stops a part, press **Go on** below it first. What the AI then writes belongs to the same part.
  - **A folder** lets the AI work in `workspace` under your action policy. A chat with an agent that you set up has the tools that its plan names, and no others. Ordinarily it can read and list files without asking. It asks before making changes. Your own yes can cover a small change. Deleting or moving files and running commands usually need two other people unless House rules allow one. To choose checks, open **A folder** again, select them under **Check the work with** and press **Use these settings**. Read each result below the answer. Open **Check output** for the details.
  - Watch the steps above the answer. A search that found nothing counts as done, and its step says so. Expand the plan above the message box to see what comes next. For a request you can decide here, read the change and expand **The exact call** for details. Choose **Yes, once** or **No**. The line under the answers says what happens after each. Check the recorded result to see what ran. If the file changed while you were deciding, ask again. If too few people can decide, an owner can invite someone. An owner who works alone also sees the way to **Make my own yes enough**, where the rules allow it. You can also say no and write what the AI shall do instead. If the request needs more information or another person, open **Approvals** in the new tab. Close it to come back.
  - Write on while the AI works. Your message waits above the field and goes out when the answer is complete. **Change**, **Move up** and **Take out** stand beside each waiting message. In a chat with a folder, **Send it now** puts the words into the running work. If the AI cannot take them, they stay in the box. Check the answer before sending again if delivery is uncertain. **Stop** asks the AI to stop.
  - **Change** under any of your questions brings its words back. The chat goes on from there in a copy, and the old chat stays as it is. In a chat with a folder the files also stay as they are: the box says so and links to **Changes**. A long question shows its beginning, with **Show all of it**.
  - While an AI thinks, the chat shows **Thinking** with the seconds. Afterwards **Thought for 12 seconds** stands above the answer. Press it to read what the AI reported about its thinking. Some AIs report nothing.
  - Press **+** and choose **Ask something aside**, or type `/btw`, for a question beside the chat. It also works while the AI writes. The AI knows what was said in the chat, and the chat never sees the question. In a folder it only reads. The question goes into a signed copy that is put away when you close the box. **Keep it as a chat** keeps the copy in your list. The answer costs as much as one in the chat.
  - **Shift+Tab** in the message box goes to the next way of working: ask as usual, plan first, only read. Choose **Small changes without a question** in the menu only.
  - The menu of a chat has **Find words in this chat** and **Copy a link to this chat**. Only you can open the link. Somebody else reads “Nothing here for your account” and goes on in a chat of their own. AMC does not say whose chat it is, or whether there is one. In the Mac app, **Command+F** also finds words in the chat.
  - When the company of an AI has named a day within 60 days on which it ends, the chat says so with **Choose another**. AMC knows the day from the list of models that it last read, also after a restart. `amc chat` says it in its first lines.
  - **Keep** under your own question puts it into the list that **/** opens. Write a word in square brackets, such as `[customer]`, for a part that changes. **Tab** goes to the next blank, and AMC asks once when a blank is still open.
  - In a chat with a folder, type **@** and pick a file. Its name goes into your message, and the AI reads the file with its own tool. AMC leaves out files that can hold keys or passwords.
  - A Word, Excel, PowerPoint or OpenDocument file goes along as its words. AMC takes them out on this computer. Pictures, remarks and hidden sheets, slides and words stay out, and nothing inside the file runs. AMC refuses a file that is much larger inside than it looks. A file in your folder can be larger, because the AI reads it there.
  - A PDF goes as it is to Claude, Gemini and OpenAI Responses. Every other AI gets its words, up to 7 MB and 200 pages. A program of this computer reads them: PDFKit on a Mac, `pdftotext` on Linux when it and `bwrap` are installed. It sees this one file, has no network and writes nothing, and AMC keeps no copy. **Read what the AI gets from** the file shows the words before you send them, also for a Word or Excel file. On a Mac, Chat can send up to twenty scanned pages as pictures if the AI reads pictures.
  - Use **More** below an answer or the chat menu to **Save as a Word file**. Headings, lists and tables stay in place.
  - With a key from OpenAI, press **+** and choose **Make a picture**, or type `/picture`. Say what it should show, choose a shape and how good it should be, and press **Make the picture**. The box shows the price first, 2 to 6 cents, and your account at OpenAI pays. Then save the picture or put it into your message. AMC keeps no copy. The record says who asked, which AI made it, what it cost, and holds the fingerprint of your words and of the picture. AMC makes no picture while an emergency stop is on, where the rules of your organisation or folder forbid OpenAI, in a regulated project, when your own limit for a month has no room for it, or in a folder with a limit in dollars, because it cannot count pictures toward that limit yet.
  - A formula in an answer looks like a formula. One that AMC cannot read whole stays as the AI wrote it. Copy gives the text of the AI.
  - Drop a picture or a text file on the chat. AMC makes a picture that is too large smaller and says so beside its name. After a reload, the page shows the size of a picture and not the picture itself.
  - An AI often writes a diagram as text, in the language Mermaid. **Draw it** above such a text asks the AI for a drawing of it. That costs one ordinary answer, and the drawing then opens beside the chat by itself. **Show it** opens it again.
  - **Show it** above a page, a drawing or a document opens it beside the chat. When the AI writes a changed one, the versions before it stay one press away. **Copy**, **Save as a file** and **Ask for a change** stand below, and a document also has **Print**. AMC runs no program in such a page and loads nothing from the web for it. A file with one of these in your folder opens the same way under **Changes**, **Files**: choose **As it looks** or **As text**.
  - A step above an answer opens with a press. A long result shows its beginning and its end. **Show all of it** opens the rest and **Save as a file** keeps it. For a result over 1 MiB, AMC gives the command that reads it in the terminal.
  - In a long answer, **To the newest line** goes to the words that are being written. Mark a passage and choose **Ask about these words** to quote it. **Read it aloud** in **More** uses a voice of this computer.
  - The menu of a chat, the three points beside its name, begins with what the chat cost so far. **At least** means that AMC does not know the price of every request. Pro adds the tokens.
  - Under **Settings**, **Look and reading**, Pro has choices for code, the line under an answer, how much of the work you see, and the voice. With Pro, **Keyboard** has what **Enter** does while the AI works.
  - **Put it away** takes a chat out of the list until its next message. **Close for good** ends it, and you can still read it ([Your chats](CHATS.md)).
  - **Delete this chat** says what AMC keeps.
- **Sign in** opens the **Welcome back.** page. Use your workspace account here. Open **More ways to sign in** to learn how to [pair another device](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/PAIRING.md#lan-mode).
- **Build an agent** is the project page. On Home, choose **Give an agent a job** for a new plan. For the guided example, a local owner can open **More** and choose **Try a guided example**. When **Choose who approves actions** appears, check which actions need another person. Use **Save these approval rules** to keep your choice. Follow the [A4 guide](A4_FORGE.md) to choose a pack, write instructions, test a draft and review a plan. In **Setup**, **Rules** and **Go live**, choose **Answer them**. Check the papers and choose **Write the plan**. **More answers (optional)** opens the full form.
- **Run a task** with files from a new **Chat**. Press **Only this chat** and choose **A folder** when available. Under **What do you need?**, choose **What is in this folder?** or write your own request. In **Task settings**, pick an agent if several are available. Select **Choose folder access and limits** to review what the AI may do. Pro also offers **Check setup**. Return from the chat list. In **More for this chat**, **Close and verify** checks the record. Review the answer separately for mistakes. On Home, **See an agent at work** opens a sample in Chat for people who cannot open North Clinic. Choose **Yes, once** to see the example record without an AI or key.
- **My agent** shows the selected agent and its next step. An owner or operator can choose **Run the full score**. Open **Score** for the questions, records and gaps behind the result. AMC withholds the level if it cannot check the records. **What it did** shows the last 24 hours. AMC’s own notes stay in Evidence and do not change the last contact time. An owner can choose **Change its name**. **All agents** opens the list. Choose **Pro** for downloads and shared work. Under **Tests by plan** an owner lets AMC score and test the agent every day or after a change. [Helpers and schedules](HELPERS.md#let-amc-test-an-agent-by-itself) explains it.
- **Connections** shows your AIs, tools and **Messages to people**. Under **Programs AMC can watch**, compare the installed mode with what the program supports. A past record cannot show that the program is still running. [Check which tools AMC can observe or control](adapters/CONTROL_MATRIX.md).
- **Connect something** asks **What do you want to connect?** Choose **An AI** to sign in with ChatGPT, paste a key, use a local model or try Chat with made-up answers.
- **Target levels** explains **What the sliders change**. **Save target levels** sets the goal. Your score still depends on evidence.
- **Governor** lists **What the agent may do here** under the current action policy. Use **Show the reasons** to understand which actions can run, need approval, allow a dry run or are blocked.
- **Tools (ToolHub)** shows **Tools this agent can use** and **Actions waiting for a decision**. The API calls proposed actions pending intents.
- **Approvals** opens **For you**. **You asked** shows your requests. Choose **See what you decided** to open **Decided**. Use **Search and filter** to find requests for one agent. Inspect the whole call before approving. If Studio cannot show it safely, follow the request’s terminal instructions. Project approvals follow that project’s rules.
- **Evidence** shows your case files and the records of a day. An owner can choose **Make a case file** to select an agent or the whole workspace, name the reader and read the papers before sealing the file. An owner or auditor can choose **Save a summary** to get [one page about some days](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/EVIDENCE_SUMMARY.md). **How strong is a record?** explains the marks. With **Pro** on, **Look closer at one agent** lists **Agent sessions**, score runs and findings, and an owner or auditor can export them. Run a score on **My agent**.
- **Industry Packs** starts with **Pick your field**. Choose one of the seven stations, then **Open** a pack to review its questions and rules. The legal content is experimental. Get qualified advice about your own obligations before relying on a pack.
- **Live runs** shows **What is running now** and **Agent sessions**. An open session can be idle. When there are more than 50 sessions, the counters cover the newest 50. Look for unreadable records before drawing conclusions.
- **About you** keeps a note for chats. Choose **Who may read it** and **See it as an AI gets it** to check the words before sharing them.
- **Schedules** lets AMC ask an AI at set times. An owner chooses **Plan a question**, writes it, chooses the AI and the times, and signs with a password. With a tick, the AI may read the files of this folder, and it changes none. Each answer becomes a chat. [Helpers and schedules](HELPERS.md#ask-an-ai-at-set-times) explains it. In Pro the page also lists everything else that AMC does by itself, with **Pause**.
- **Skills** lists the instructions you can use in a chat and the ones waiting for review. Choose **Write one** or **Bring some from another assistant**. Read the files and warnings before allowing a skill.
- **Bring your things** lets you look through **Claude Code and Codex** on the computer running AMC or **Paste what any assistant knows about you**. Select what to copy and review it before you confirm. The first lines name what the open folder has already: hooks, helpers, rules, skills and commands. Each line has a button to the page where you decide. Before you trust the folder, AMC only says what waits there.
- **Your profile** shows your roles and **How you sign in**. Choose **End it** beside a sign-in or **End all the others** to keep this window. You can set your name for signatures once. **Change how you are shown** sets the name AMC greets you with, your letters and a colour. Only you see them. **Connect an AI** opens Connections.
- **What an AI may do** says in six sentences what agents may do in this folder. An owner can **Switch off** a tool, read what changes and sign it. With **Pro** on, **All tools** lists each tool with its limits.
- **House rules** shows the saved daily limits. AMC distinguishes a folder that never used a rule set from one whose last set it cannot identify. **See rule sets** compares a set before an owner replaces rules. **See who decides what** opens People and roles. AMC shows limits from a signed file. Under **Who must say yes**, an owner can preview a rule and confirm each warning before saving it.
- **All tools** groups the console pages and searches old names too. **First match** moves focus to the first result. At high zoom, **All parts** returns to the groups. The expert pages have an **All tools** link above the title. In Simple they show plain words, and **Pro** adds the codes, the places of files and the exact numbers.
- **People and roles** (Users) lets an owner **Invite someone** to approve work, to chat or only to look, **Add** an account, **Change role**, set a **New password** for somebody else or **Take out** a person. A password change needs the owner’s next six numbers. AMC tells the person and the other owners. **More** holds [the last day of an account, somebody who answers for an absent person](RBAC.md#an-account-that-ends-and-somebody-who-answers-for-you), the second step, and **Correct the name** for a mistake in the name for signatures.
- **Help**, in the menu under your name, opens on every page. It has **Guide to this page**, **How AMC works**, **Keyboard shortcuts**, **Words in AMC**, **What is new**, **Try an example** for an owner on this computer, the check of this AMC and a link to ask a question on GitHub. **How AMC works** has four steps. **Words in AMC** begins with its nine tools.
- **Settings** changes how AMC looks and works for you. Look for a word or choose a part, see **What I changed** and put a setting back. It also has **Check this AMC**, **Records and copies**, the settings that count for everybody here, and links to the rules of the workspace. See [Settings](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SETTINGS.md).
- **What leaves this computer** shows every way out that AMC has and which ones are open. Owners and auditors also see **What went out** in the last 30 days. Open it from the menu under your name, from the first page of Chat, or from **Settings** under **Privacy and history**. See [What leaves this computer](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/WHAT_LEAVES.md).
- **Keys for signing** says who signs the records. **The keys** lists each signing key. Owners and auditors see each key with its use, its place and its age, and can save the public half. A new key needs the password of the key store and is made in the terminal. See [Key lifecycle](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/KEY_LIFECYCLE.md).
- **Passes** shows the revocation list signature. An owner can choose **Review access** after the list verifies. Check the address, model, duration and limits before [granting temporary text access](LEASES.md). Keep the ID for **End this pass**. Clearing the token from the page leaves the pass active.
- **Budgets** shows the JSON configuration. An owner can edit daily and per-minute limits or choose **Edit as JSON**. A daily dollar limit blocks AI questions in AMC until a signed price covers the exact request. See [price limits](BUDGETS.md). Review the changes before selecting **Apply budgets**. Unknown usage does not mean zero.
- **Drift** lets an owner or operator run a drift check with **Check for drift now**. An owner can choose **Review local rules** and then **Sign and save local rules** in a new workspace. These [starter rules](DRIFT_ALERTS.md) record incidents locally without sending alerts or freezing actions. AMC needs at least two full scores for the same agent. In a local workspace, use **Open My agent** and choose **Run the full score**. In host mode, run the score from a terminal in the workspace folder. Collect new evidence before scoring again. Check an alert against the drift record before acting on it. A result with no alert covers only the configured rules.
- **Benchmarks** shows **Results saved here** and **Results from elsewhere**. Check what the file contains before using **Ask to publish**. Publication requires an owner.
- **Transparency log** shows the **Fingerprint of the whole log** and **Latest 100 entries**. Compare the fingerprint with a trusted copy.
- **Policy packs** lets you **Describe** a pack, inspect proposed changes with **Diff** and **Apply** them when authorized.

## Role restrictions

AMC hides or disables actions your role cannot take. Run a task, Build pack, Run compare and Refresh binder cache require an operator or owner. Publishing benchmarks requires an owner. An operator can refresh the working copy of a case file. Saving or requesting an outside copy requires an owner signed in directly on the computer running AMC. Building a review packet requires an auditor or owner. The server checks the current role again on every request.

Viewers can still read the unsigned Monitoring report, refresh a binder view and filter the approvals inbox. If Studio refuses a first task submission for lack of a role, the draft stays in place. A refused retry cannot settle an earlier submission whose response was lost. Refresh status to check that submission.

## Case files

A case file holds the results that one reader needs, and a fingerprint of every record behind them. Read **Missing** for records AMC could not check, unavailable references and papers someone left out. The file includes the required report, even when a separate paper about the same subject is omitted. Removing a paper cannot remove a required result. A blank score means unknown.

### Prepare and save

Sign in as an owner on the computer running AMC. On **Evidence**, choose **Make a case file**. On **Case file** (`/console/auditBinder`), select an agent or the whole workspace. Choose **Look at it first**. Check the names, results and missing records. Tick **I read what goes out**. Choose **Make the file** for a local copy or **Ask to send it outside** to request review.

AMC reads the records again when it makes the file. Review the saved copy before sharing it. **Check it again** checks its seal. To create a local copy from the terminal, use `amc audit binder create --scope workspace --out case.amcaudit`.

### Save the exact preview through the API

Use the Studio API on the computer running AMC. Both requests need the signed-in owner's session cookie, the matching Origin and the session's `x-amc-native-csrf` header. Use the console's `apiPost` helper for these requests.

1. Send `POST /audit/binder/preview` with the selection below. Choose a workspace, agent or node and give its ID. The reader can be a board, auditor or authority. Leave out any of `agent`, `job`, `rules`, `decisions`, `tests` and `actions` by listing them in `omit`.
2. Check the papers, omissions, names, settings, results and fingerprints. The response includes the exact files as Base64, including the public key. AMC will add its seal and pack these files. To change anything, make a new preview.
3. Within 15 minutes, send only `reviewId`, `digest` and the same `externalShare` choice to `POST /audit/binder/export`. A changed selection needs a fresh preview. If AMC finds private text, leave that paper out or correct the source. Required results must be corrected at the source.

```json
{"scopeType":"WORKSPACE","scopeId":"workspace","reader":{"kind":"auditor","name":"Inspector"},"omit":[],"externalShare":false}
```

The default period ends at preparation and covers 30 days. To choose a period, give both `fromTs` and `throughTs` as UTC milliseconds since 1970. Both endpoints count. A custom period leaves the latest report in place. Current settings and rules describe preparation time. Historical rules may be unavailable.

The signed audit policy controls free text. Under `privacy.allowFreeTextFields`, the field names for the papers are `preparedBy.name`, `agent.name`, `job.job`, `decisions.by.name` and `decisions.reason`. They are withheld by default. Even permitted fields must pass the privacy check. The reader label, stable identifiers and fingerprints are public. Use a short reader label without contact details.

### Choose who can save a copy

- **Keep it on this computer** with `externalShare: false`. The local owner can save even a damaged file for inspection. Always check the seal and code.
- **Send it outside** with `externalShare: true`. Two other people must agree first, including an owner. Set up signed approval rules before preparing this copy. Eligible reviewers read `GET /audit/binder/reviews/{approvalRequestId}` and use its `requestDigestSha256` as `expectedRequestDigestSha256` when deciding. An owner then posts only `approvalRequestId` to the export route. AMC saves the file and sends no email.

Use `GET /audit/binders` to find the file number and `GET /audit/binders/{binderId}/file` to save the complete archive. An auditor or an owner connecting from elsewhere needs approval for those exact bytes on every download. Earlier approvals without a reviewed copy do not grant this access. Anyone with control of the computer can still copy local files or backups.

Use `GET /audit/binders/{binderId}/verify` to check the seal and the server's trust in the signing key separately. A 422 response can mean a whole file with an untrusted key. Check `report.integrity`, `report.issuerAdmission` and `ownKey` before drawing conclusions. Send the file. Give the code another way, using a contact the reader knows. See [Check a case file offline](START_HERE.md#check-a-case-file-offline).

## Device Access

- Keep the default local address unless you intend to share Studio on your network.
- The pairing address contains no admin token. Open it on the other device and enter the pairing code separately.

## Check connections

Open **Connections**. For Claude Code or Codex, choose **Connect something**, **An agent I already have** and the program. [Review the files first](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/PAIRING.md#watch-claude-code-or-codex). **A tool for agents** shows [terminal instructions](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/PLUGINS.md#connect-a-tool-or-message-channel). To set up Teams, choose [Messages to people](APPROVALS.md#lifecycle-delivery).

A direct local owner session can list saved MCP servers with `GET /api/v1/mcp/servers`: their granted tool names and kinds of action, whether each one is on in this folder, what AMC starts or calls, and the names of its saved keys. This check starts no server. The page shows them under **Tool programs**, where the owner at this computer adds, tries, switches or removes one ([NATIVE_MCP.md](NATIVE_MCP.md#see-try-switch-and-remove-on-the-page)). `GET /api/v1/watch/hooks` checks all four programs together. Results can be ten seconds old.

`GET /leases` lists unexpired passes with issuance evidence and reports revocations. AMC cannot list every older pass. Check the permissions and expiry separately before relying on a pass.

Choose one enabled channel to test from Studio. The test requires the local owner. Check `lastDeliveredTs` in `GET /integrations/status` for the last successful delivery. A blank time means AMC found no success. See [connector setup](CONNECTORS.md) for the review steps.

### One agent at work

**Agents** shows the part and the step of each agent on its way, such as **Setup, step 2 of 8**, and one next step. Home and the page of the agent name the same step. **Nobody can decide it yet** means that a plan waits for a yes and nobody on it may give one. Open the plan and add a person.

As soon as its Setup is carried out, an agent says **Works here, in Chat**. It says so again when its rules are signed off and AMC does not run on a server. When other people approve one with a high or critical risk, its sign-offs come first ([A4_FORGE.md](A4_FORGE.md)). Choose **Open a chat with it**. The chat begins with its name and its job. AMC sends the signed notes of the approved plan along with every question.

On the page of an agent, **What it may do** names the tools that its Setup gives it. An agent that gives advice only uses no tools. Open **Rules** to see what AMC currently allows. A block can be temporary. A yes alone does not tell you that an action ran. Open **What it did** for your runs and recorded steps. It begins with **Now**, the work of all agents at this moment, with **Stop** beside your own. [Helpers and schedules](HELPERS.md#see-what-works-now) explains it. **Tests** shows checks on made-up examples separately from the score. When you try a job, read the exact questions and instructions before sending them to an AI.

An owner can choose **Stop every agent**. This stops new work through AMC, including questions from chats. A running action may finish. Close programs AMC only watches where they run. Tell the people who need to know. Check the stop status before you try again. Opening work again leaves separate stops and project holds in place.

Choose **Reports** on the stop page to open **Something went wrong**. Owners and operators can write a report and record what they found. Closing a report does not reopen work. Check any outside notice requirements with an expert. AMC does not file notices.
