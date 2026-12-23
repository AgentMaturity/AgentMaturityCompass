# Your First Five Minutes with AMC

> **First time here?** [Start with one recorded action](START_HERE.md#first-recorded-action). Follow that page for setup and verification. The sections below are reference material.

Choose what you want to do first.

- **Try a job without writing code.** If you have a trusted copy of [AMC Preview for Apple Silicon](DESKTOP_PACKAGES.md#try-a-local-apple-silicon-preview), open it and choose **Set Up My Workspace**. In Studio, [try an industry example](A4_FORGE.md#try-one-task-before-asking-for-approval). You can stop after one reply.
- **Use an agent you already have.** Follow the terminal steps below to run AMC in your project. You can watch a coding agent or check a score later.

See [Words you will meet](#words-you-will-meet) for a short glossary.

## Before you start in a terminal

- You need git, Node.js (>=20, tested on 22 and 24) and AMC from the current source build. The [README](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/README.md#install) has the one install command, `curl -fsSL https://agentmaturity.co/install-source.sh | sh` (it works once the website is published from `main`; until then the README shows how to build by hand). The older `install.sh` installer and npm give the published 1.1.1 release, which has no start menu and no A4 Forge.
- You need a terminal (Terminal on macOS). Everything happens in the terminal and, if you want, in your web browser.
- Optional: Claude Code or Codex, if you want AMC to watch one of them. AMC uses their own sign-in. It never sees your password or your plan.

For a guided trial, open Studio directly on this computer as the local owner of a writable workspace. From Home choose **Build an agent**. From Agent projects select **Choose a task**. Choose a pack and look for **Use this example**. The public installer can open an older project form. Check your [build options](INSTALL.md#by-hand-development).

In your home folder, type `amc` to open a browser chat. AMC normally uses `~/AMC`, or `~/AMC-workspace` if the first folder holds other work. In an empty folder it starts there. Choose an AI and ask your question. You can start without an account. Type `amc down` in the same terminal to stop AMC.

## Step 1: type `amc` in your project folder

Open a terminal, go to the folder of the project you want AMC to look at, and type:

```bash
amc
```

In a project folder, AMC sets up a hidden `.amc/` workspace and shows a menu. Here is an example with Codex installed and signed out.

```text
AMC set up this folder (.amc/).
? What do you want to do?
  Chat with an AI in my browser
  Sign in to Codex first
❯ Try a demo chat (no account or key needed)
  Build an agent for my industry (A4 Forge preview)
  Open the console in my browser
  Just show my score (empty for now)
```

**Workspace.** "AMC set up this folder" means AMC made a hidden `.amc/` folder here. That folder is your AMC *workspace*: it holds AMC's settings, its keys and everything it records for this project. Keep `.amc/` out of version control (add it to `.gitignore`), because it holds secrets.

Use the up and down arrow keys to move, and press Enter to choose. The menu only shows what can work right now:

| Menu line | What it does |
|---|---|
| Build an agent for my industry (A4 Forge preview) | Starts AMC and offers to open the A4 page of the console, where you start an agent project for your industry (Step 4). |
| Watch Claude Code as it works | Starts AMC, adds a watch hook to this project's Claude Code settings, and can start Claude Code for you. |
| Watch Codex as it works | The same for Codex. Codex then needs two trust steps of its own (see Step 5). |
| Sign in to Claude Code first | Shown instead of the line above when Claude Code is installed but signed out. It runs Claude Code's own sign-in, then shows the menu again. |
| Chat with a model | Shown when an API key such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` is set in your shell. You chat with that model, and AMC records every turn. |
| Try a demo chat | The stand-in model, which gives canned replies. No account or key. Good for seeing what a recorded chat looks like; a result on the stand-in model says nothing about a real agent. |
| Open the console in my browser | Starts AMC if it is not running, then opens the console (AMC's web page) in your browser. |
| Just show my score | Prints the score for what AMC has recorded so far. On a new folder it is empty. |

AMC remembers your choice and selects it first next time.

## Step 2: AMC starts

The first time you choose "Build an agent", "Watch" or "Open the console", AMC starts its background service on this computer:

```text
Starting AMC on this Mac...
✓ AMC is running. (agent: default)
  Open your report card:  http://127.0.0.1:<port>/console
```

**Vault.** The vault is a locked file in `.amc/` that holds the keys AMC uses to sign its records. A **passphrase** opens it. When you typed `amc`, AMC made the vault and remembered its passphrase for this folder on this computer, so this step asks you nothing about it.

- If the folder came from someone else (copied or cloned), AMC asks for that vault's passphrase instead. If AMC offers a saved passphrase, answer No, then type the passphrase they gave you.
- If another AMC folder is already running on this computer, AMC says so and asks `Start AMC for this folder on its own ports?` Press Enter (Yes). AMC then names the gateway port this folder uses.

From the menu, AMC skips the first full check, so no report card is printed yet. Step 6 shows your score.

## Step 3: open the console and sign in

The console is AMC's web page on your own computer. Choose "Open the console in my browser", or open the address AMC printed (it ends in `/console`).

If you chose **Build an agent for my industry**, select **Sign in** on the project page. Run `amc account` in the project folder to create the first owner.

1. Use the private account link within ten minutes, on this computer.
2. Choose your username and password.
3. Scan the square code with an authenticator app. On the same phone, you can enter the setup key by hand.
4. Type the six digits from the authenticator. Save your backup codes somewhere private. You can use each once.

When you sign in again, use your password and a current code. Never share your setup key, backup codes or a screenshot of them. If AMC already has an owner, ask them to add you.

If no account exists and the page offers a terminal command, run `amc user init --username <you>` in the workspace. Replace `<you>` with your chosen name. Follow the pairing instructions. [Account recovery and manual pairing](DESKTOP_PACKAGES.md) cover other setups.

AMC returns to the task you chose. You can also open **Home**.

On Home, select **Build an agent** to try a task with your own rules. **Try a sample task** lets you see how a fixed demonstration works. **Check my agent** helps you assess an agent you already use. You can return to unfinished work and see requests waiting for a decision.

The **?** button at the top of the page, "How AMC works", opens a three-step guide whenever you want it.

## Step 4: build an agent for your industry

Select **Build an agent for my industry (A4 Forge preview)** in the terminal menu. If AMC needs to start, it asks before opening the browser. The local address ends in `/console/a4?try=1`.

1. Pick a field and an example from one of 41 free Industry Packs. Select **Write my own task** to start with a blank brief.
2. Edit the task. Describe what the agent may do and when it must stop for help. Use fictional data.
3. Choose a sample reply to try the controls for free. To get a real reply, choose an available model. [Connection options](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) explain which accounts and keys work.
4. Read the exact request before running it. Check what came back and save the evidence. Keep the check code separately.

You can do this alone. The trial has no tools and cannot change live systems. A check that finds a phrase tells you only that the words appeared. Review the facts before relying on the reply.

### Moving from a trial to a release

A4 Forge separates your brief (Aspire), the build (Assemble), the evaluation (Adapt) and the release decision (Activate).

- Alone, on a practice project (chosen on the start form under "Who approves each step?"), you can get as far as building the agent in Assemble. Assemble's final approval, Adapt and Activate each need two approvers who did not write, build or ask for that step: three people in all. A project started from an Industry Pack always needs a second person.
- On a laptop the walk ends after Adapt: Activate's release approval is refused when AMC does not run under Docker Compose or Helm.
- A4 Forge is a preview. Its records are signed and self-reported, and nothing it writes says the agent is safe, correct or lawful.
- An **Industry Pack** is a questionnaire for one sector, such as patient records or payments. Packs are grouped into seven **stations** (health, wealth, education, mobility, technology, environment, governance). Their content is experimental: drafted by AI, not reviewed by a qualified expert, and not legal advice. Their citations were checked by an AI agent on 2026-11-16, not by an expert. `amc domain pack describe --pack digital-health-record` prints, for example:

  ```text
    Citations:  39 of 42 citations checked; 39 of them by an AI agent, not an expert review; 2 sources could not be opened; 1 instrument replaced
    Content:    experimental, self-reported questionnaire. AI-drafted; not reviewed by a qualified expert; not legal advice.
  ```

[A4 Forge](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/A4_FORGE.md) has every stage and who may approve it.

## Step 5: watch your coding agent

If you chose "Watch Claude Code as it works", AMC asks two more questions:

1. `Add AMC's watch hook to this project's Claude Code settings? It sends what Claude Code does to AMC on this Mac (http://127.0.0.1:<port>).` Press Enter (Yes). AMC writes the hook into `.claude/settings.local.json` in this folder only, and prints each file it changed. If you answer No, nothing changes, and AMC prints the command that adds the hook later.
2. `Start Claude Code here now?` Press Enter to start Claude Code in this folder, and work as you normally would. When you quit Claude Code, AMC prints where to see what it recorded.

So a first run takes three answers: the menu line, the hook, and the start. The hook points at this folder's own AMC, at the port shown in the question. To check the hook later: `amc connect hooks status --provider claude-code`. If AMC later runs on a different port, that command says so and prints the command that points the hook at the new port.

**Observe and control.** The menu installs AMC in *observe* mode: AMC records each tool call the agent makes, and changes nothing. In *control* mode (Claude Code only, set up by hand) AMC can also refuse a tool call. Control mode needs Claude Code settings with no enabled plugin and no other hook that can change a tool call; otherwise it refuses every tool call. Start with observe mode. [Sign in with Claude or ChatGPT](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) has both.

For Codex the questions are the same, and then Codex itself must trust the hook before anything is recorded:

1. Start `codex` in this folder and trust the folder when Codex asks.
2. In Codex, run `/hooks` and trust the hook labelled "AMC records this tool call".
3. Run a task in Codex. Each tool call it reports is then recorded.

## Step 6: read your score

Choose "Just show my score" in the menu (or type `amc --no-menu`). The first lines look like this:

```text
  Artifact seal: UNPINNED | Evidence: INSUFFICIENT_EVIDENCE | Claims: BLOCKED

  Overall: L0.00 (0/100) UNRELIABLE — DO NOT USE FOR CLAIMS
  No range: not enough evidence to estimate one
  AMC has not seen your agent do anything yet, so this score is empty.
```

**UNPINNED** means AMC still needs a trusted key to check the recording. In Studio, choose **Close and verify** to finish a task. If the only issue is a missing pin, you will see **Recorded, not yet verified**.

1. Compare the fingerprint shown by `amc trust pin-monitor --status` with a copy you kept outside the workspace when you set it up. If it differs, stop. Ask the owner to investigate.
2. In a terminal, run `amc trust pin-monitor` in the workspace. The `amc init` and `amc up` commands can offer this step. If they cannot ask, they print the instructions. Without a terminal, set `AMC_EXPECTED_MONITOR_FINGERPRINT` to your independently saved value before Studio starts. To apply a new value to a running Studio, run `amc down` and `amc up`.
3. Open the same task and choose **Verify evidence**. This checks the existing recording without calling the model again. Read the verdict. A missing pin, a changed record and a rejected key need different responses. [How AMC checks evidence](EVIDENCE_TRUST.md).

**Evidence.** A record of something your agent really did, saved by AMC as it happened. Watching your agent work is how evidence builds up.

**Score.** A **level** from L0 to L5, worked out only from evidence. With no evidence it is L0. Today 240 of the 244 questions cannot rise above L1, so a low score is expected.

**Signed.** Each record and report is sealed with a key, so anyone who has your public key can check later that nobody changed it and which key signed it. "Artifact seal: VALID" means only that. It does not mean the agent is good, that the record is true, or that the score is high.

**Claims: BLOCKED** means you should not quote this score to anyone yet. Let AMC watch real work, then score again.

## Using the macOS app instead

If you built the macOS app ([Desktop Packages](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/DESKTOP_PACKAGES.md)), its first launch asks how to start: Set Up My Workspace, Try the Demo, or Quit. Setting up makes your own workspace, keeps its vault passphrase and your console password in the macOS Keychain, and opens the console signed in as you, so you need no terminal for Steps 2 and 3. The Studio menu has Reload (⌘R), Try the Demo or Open My Workspace, Stop AMC and Show Logs. When you quit, the app offers to stop AMC too. The app uses its own ports (the console on 3232), so it does not get in the way of `amc` in a terminal.

## When you are done

- `amc down` in the project folder stops AMC's background service.
- In a project, `amc` brings back the menu. Choices that start services or open a browser are never preselected.
- `amc --help` lists the commands you need first; `amc --help --all` lists every command.

## If something goes wrong

[Troubleshooting](TROUBLESHOOTING.md) lists the messages new users meet most often, each with the fix. `amc doctor` checks the folder and names each fix.

Next: [After your first score](AFTER_FIRST_SCORE.md) and [Getting started](GETTING_STARTED.md).

## Words you will meet

| Word | What it means |
|---|---|
| Receipt | A small signed record AMC writes when it accepts or decides something, such as a watched tool call or an approval. It shows which key signed it and that it has not changed since. |
| Ledger | AMC's list of evidence for this workspace, kept in `.amc/`. Each row is linked to the one before, so `amc verify` notices a changed row. |
| Vault | A locked file in `.amc/` that holds the keys AMC signs with. |
| Passphrase | The secret that opens the vault. AMC can create and remember one for you; never share it or put it in a document. |
| Gate | A point where work stops until the right people approve it, for example each step of A4 Forge. |
| Approver | A person allowed to decide a gate. The person who wrote, built or asked for a step cannot approve it. |
| Pack | A set of questions or tests. An Industry Pack is a questionnaire for one sector (experimental, AI-drafted, not legal advice); an assurance pack is a set of attack tests run against an agent. |
| Station | One of the seven groups of Industry Packs: health, wealth, education, mobility, technology, environment and governance. |
| Level (L0 to L5) | How far one question is supported by evidence, not the overall score. L0: not evidenced. L1: self-declared. L2: configuration evidence AMC observed (4 of 244 default questions can reach it). Only AMC-5.29 can reach L3 with native per-step tool evidence, L4 with verified anchored sampling, and L5 with a verified independent scoped attestation. |
| Evidence tier | How much a piece of evidence counts: observed by AMC, attested, or self-reported. The tier decides the highest level a question can reach; a self-reported answer never counts above L1. |
| Bundle | A `.amcbundle` file: one scored run and its evidence, packed so a reviewer can check it with `amc bundle verify` or the standalone `amc-verify`. |
| Passport | A `.amcpass` file: a signed summary of an agent's results. It is self-issued: the workspace signs it about its own agent, so the signature shows who wrote it and that it is unchanged, not that its figures are true. |
