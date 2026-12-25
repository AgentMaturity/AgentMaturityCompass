# Your first five minutes with AMC

Start in an empty folder you own. Follow [one recorded action](START_HERE.md#first-recorded-action) with made-up data while you learn what AMC records.

## Get AMC

On macOS or Linux, use Git and Node.js 22 or 24 with Corepack.

```sh
curl -fsSL https://agentmaturity.co/install-source.sh | sh
```

Open a new terminal after the build. [Other installation options](INSTALL.md) include Windows.

## Ask a question

Type `amc`. The private link opens Chat on this computer. If it does not open, follow the link yourself.
In your home folder AMC uses `~/AMC` or `~/AMC-workspace`. Read the folder line before you continue.

Type “The clinic opens on Monday. What information is missing from this notice?”
Check where your words will go and press **Send**. If AMC asks which AI should answer, choose one. An online answer can cost money.
Look for a question about opening hours. Reject an answer that invents the hours.

## Choose an AI

For a terminal chat, type `amc chat --tools none`. Enter the AI company and model name.
If AMC asks for a key, use its hidden prompt. The company receives your words and may charge you.
[See the connection options](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md).

To try the recorder without an AI, type `amc chat --provider stub --tools none`.
AMC repeats your words. Read the line under the answer. Type `/exit` to leave the chat.

## Give an agent a job

In a project with files, `amc` shows a menu. Move with the arrow keys and press Enter.
Available choices depend on your folder, AI keys and installed helpers.

- **Chat here in the terminal** asks an AI about this folder. AMC finds an AI that runs on this computer by itself.
- **Give an agent a job** opens the five questions for a new plan after you agree. For the [guided example](A4_FORGE.md#try-one-task-before-asking-for-approval), open **More** on Home.
- **Try made-up answers** lets you see how recording works.
- **Score this folder** uses records AMC already has. A new folder may have no score.
- **Watch Claude Code** or **Watch Codex** appears when that helper is signed in.
  AMC asks before adding a hook to the project. The other program reports calls. Watching cannot prevent them.
  In Codex, check that you trust the folder and the hook under `/hooks`.
- If you see **Set up file edits and commands**, review the folder and its rules first.
  Sign in as the owner if asked. Review the exact change before saying yes.

AMC can preselect a previous choice if it is still available.
It will not preselect a choice that starts services, opens a browser or changes your setup.

## Check a record

In the folder AMC printed, type `amc verify`.
If AMC does not trust the recorder key, [compare its fingerprint](GETTING_STARTED.md#pin-your-monitor-key-once-per-workspace).
Use a copy you trust from outside the folder. Do not approve a mismatch.
A signature cannot tell you whether the work was right.

Type `amc sessions list` to find chats, and `amc session open` with a name from the list to go on with one. Type `amc doctor` if something needs fixing.
For an assessment from the folder, type `amc run`. For a questionnaire, type `amc score`.

## When you are done

Keep the link private. It works once for ten minutes.
Type `amc account` to create the first account and pair an authenticator. Keep your recovery codes private.
Type `amc down` where you started AMC. If you need help, see [first-run problems](TROUBLESHOOTING.md#first-run-problems).

## Words you will meet

These older terms also appear in technical reports and file names.

| Word | What it means |
|---|---|
| Receipt | A small signed record AMC writes when it accepts or decides something, such as a watched tool call or an approval. It shows which key signed it and that it has not changed since. |
| Ledger | AMC's list of evidence for this workspace, kept in `.amc/`. Each row is linked to the one before, so `amc verify` notices a changed row. |
| Vault | A locked file in `.amc/` that holds the keys AMC signs with. |
| Passphrase | The secret that opens the vault. AMC can create and remember one for you; never share it or put it in a document. |
| Gate | A point where work stops until the right people approve it, for example a change to the rules. |
| Approver | A person allowed to decide a request. The person who wrote, built or asked for a step cannot approve it. |
| Pack | A set of questions or tests. An Industry Pack is a questionnaire for one sector (experimental, AI-drafted, not legal advice); an assurance pack is a set of attack tests run against an agent. |
| Station | One of the seven groups of Industry Packs: health, wealth, education, mobility, technology, environment and governance. |
| Level (L0 to L5) | How much evidence supports one question. A person’s own answer reaches at most L1. Today 240 of the 244 default questions cannot rise above L1. |
| Evidence tier | How much a piece of evidence counts: observed by AMC, attested, or self-reported. The tier decides the highest level a question can reach; a self-reported answer never counts above L1. |
| Bundle | A `.amcbundle` file: one scored run and its evidence, packed so a reviewer can check it with `amc bundle verify` or the standalone `amc-verify`. |
| Passport | A `.amcpass` file: a signed summary of an agent's results. It is self-issued: the workspace signs it about its own agent, so the signature shows who wrote it and that it is unchanged, not that its figures are true. |
