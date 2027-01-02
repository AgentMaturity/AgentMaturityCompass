# Your first five minutes with AMC

Start in an empty folder you own. Follow [one recorded action](START_HERE.md#first-recorded-action) with made-up data while you learn what AMC records.

## Get AMC

On macOS or Linux, use Git and Node.js 22 or 24 with Corepack.

```sh
curl -fsSL https://agentmaturity.co/install-source.sh | sh
```

Open a new terminal after the build. [Other installation options](INSTALL.md) include Windows.

## Ask a question

Type `amc up`. Open the link that AMC prints. It leads to the chat in your browser. AMC also prints the folder where it works. From your home folder it takes `~/AMC` or `~/AMC-workspace`. Below a folder that has AMC already, it asks whether to work there.

1. Type “The clinic opens on Monday. What information is missing from this notice?” and press **Send**.
2. AMC asks **Which AI should answer?** Take an AI on this computer, your ChatGPT plan or a key. To look around first, take **Look first, with made-up answers**: AMC repeats your words and no AI runs.
3. Read the line below the box. It says where your words go. An answer from a company can cost money.

A good answer asks about the opening hours. A bad one invents them.

Prefer the terminal? Type `amc` and choose an AI from the list. The next time the chat opens at once. `/` shows everything, `/score` and `/a4` look at AMC, `/exit` leaves.
[Every way to connect an AI](CONNECT_AIS_AND_TOOLS.md).

## Keep your work

The first chat needs no account. For everything else, open a new terminal in the folder that AMC named and type `amc account`. It asks for a name and a password and shows a code for the authenticator app on your phone. Keep the recovery codes in a private place.

## Look at the record

Press **Recorded** under an answer. This page needs your account. It shows what AMC wrote down and signed.

In a terminal, in the same folder:

```sh
amc trust pin-monitor     # once: say yes to the key that signs the records here
amc session check         # check your newest chat
amc verify                # check the whole folder
```

**Checked** means that nobody changed the record since AMC signed it. It does not mean that the answer is right.
[Check your records](CHECK_RECORDS.md) explains every answer.

## Work in a folder with files

`amc` opens the chat in a folder with files too. `amc menu` shows what else you can do there. Move with the arrow keys and press Enter. What it offers depends on your folder and on what is installed.

- **Chat here in the terminal** or **Chat with an AI in my browser** asks an AI. The first line names the AI that AMC found.
- **Set up file edits and commands** lets an AI ask you for changes in this folder. [Let an AI work in a folder](WORK_IN_A_FOLDER.md) goes on from there.
- **Try made-up answers** shows how recording works, without an AI.
- **Give an agent a job** opens the five questions for a plan. Nothing starts. [Build an agent](BUILD_AN_AGENT.md) has the steps.
- **Score this folder** uses the records that AMC has already. A new folder has no score.
- **Watch Claude Code** or **Watch Codex** appears when that program is signed in. AMC asks before it adds a hook to the project. It writes down what the program reports and cannot stop it.

## When you are done

Type `amc down` in the folder where you started AMC. The private link works once, for ten minutes, so do not share it.
Next time, type `amc up` for the browser or `amc` for the terminal, or `amc sessions list` to see your chats in the terminal.
Does something not work? Type `amc doctor`, or see [first-run problems](TROUBLESHOOTING.md#first-run-problems).

## Words you will meet

In a terminal, `amc explain fence` says what a word means and names its guide. `amc explain` lists all the words.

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
