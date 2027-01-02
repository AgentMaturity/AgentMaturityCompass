# Try AMC with a Claude or ChatGPT sign-in

In **Chat**, choose **Look first, with made-up answers** when AMC asks which AI should answer. This needs no AI account or key. For a real answer, [connect your ChatGPT plan](#chat-with-your-chatgpt-plan) or choose **Paste a key** for an AI company. A Claude subscription does not give AMC direct access to Claude.

## Ask Codex in a personal chat on a Mac

In a new **Chat**, open the AI list and choose **Codex** under **Programs that work by themselves** when available. Check the program and account before you press **Ask Codex**. The [personal helper](ACP_DELEGATES.md#a-helper-in-a-personal-chat) uses the sign-in you chose in Codex. It can use your ChatGPT plan or your key. Check which account is active before sending. AMC starts the signed copy inside the ChatGPT app, with an empty working folder. Codex can still use your computer rights. AMC records the exchange and cannot check what happens inside Codex.

## Use your existing Codex sign-in for reviewed examples

The Apple Silicon preview can use Codex from the ChatGPT app in Applications. The [Windows preview](WINDOWS_PREVIEW.md#use-the-sign-in-you-already-have) checks the standard standalone Codex 0.178.0 installation for x64 or ARM64. The Windows connection still needs a live test on Windows. If AMC does not recognize your version, keep it and [use the ChatGPT connection](#chat-with-your-chatgpt-plan) instead.

Open Codex first and check that you signed in with the ChatGPT account you want to use.

1. Sign in as the local owner. On **Home**, open **More** and choose **Try a guided example**. Pick a field and choose **Use this example**. Review the job and limits, then choose **Save and choose a model**.
2. Choose **Use my Codex sign-in · ChatGPT plan**. Keep the details fictional.
3. Keep one example or choose **Practice 10 decisions in a fictional inbox**. Choose **Review this run**. Read the job, input and rules. You can still go back.
4. Choose **Send and run once**. This uses your ChatGPT plan allowance. Read the reply before using it. Choose **Save evidence** to keep the signed run record. For one example, you can also save the reply and any text checks you chose.

AMC checks the installed program and asks it to confirm the sign-in method. It does not ask for your password, read your login file or select an account for you. Codex handles its own sign-in and chooses its default model. The record uses `codex-default` for this selection. Check your current account before every run.

The record covers the task handed to the installed Codex program and the answer AMC accepted. Codex can add its own instructions and context, including local skills. It controls the network request. AMC cannot confirm its internal model, data location or provider-side activity. For a single example or inbox batch, AMC starts one read-only turn, offers no tools and rejects reported tool use. If the result is incomplete, check your usage before sending it again.

To test a change to the facts, choose **Draft replies to two examples**. You can use the pack's second example and its text checks. Choose **Review both drafts**. Read both inputs, then choose **Send both to Codex**. AMC sends one example at a time. It checks the first record before sending the second example. Each request uses the ChatGPT account signed in to Codex when it starts. Keep the same account signed in until both finish. AMC can check the sign-in method, but cannot tell if the account changes. Each one includes your job and just one example. AMC keeps the text checks out of both requests. If one request fails, the other may already have used your allowance. Check **Previous runs** before trying again. [How to read both results](A4_FORGE.md#review-two-drafts-together).

With practice, AMC sends the job and all ten tickets together in one request. Choose **Save evidence** for a run summary or **Save with decisions** to include this batch’s signed choices. A reviewer with your file and separately kept code can [repeat the ten checks offline](PRACTICE.md). Your main score stays the same. Codex chooses the model and you can change accounts. AMC scores each Codex request separately, up to Practice L1. It cannot tell whether a change came from the same model.

An Industry Pack also offers **Check a change in permission**. Review both fictional prompts before choosing **Send both rounds to Codex**. This uses two requests on your ChatGPT plan. The second includes the first question and its reply. If the first request does not return a complete text reply, AMC stops. A complete but wrong answer still starts the second request. AMC scores both answers at the end. The signed record identifies Codex and says that the underlying model was unavailable to AMC. Your own job and example stay out of this exercise.

Only the local owner can send a reviewed request. Background tasks, approved local-only plans and workspaces with managed settings or destination rules cannot use this option. If the option is absent or unavailable, choose another available connection.

[OpenAI describes how sign-in works](https://learn.chatgpt.com/docs/auth) and [how a single Codex request uses the saved login](https://learn.chatgpt.com/docs/non-interactive-mode).

## Chat with your ChatGPT plan

Sign in as the local Studio owner, directly on this computer. In **Chat**, press **Choose an AI** or the current AI’s name. If you see your list, choose **Connect another AI**. Select **Continue with ChatGPT** when available. Clear **Keep me signed in on this computer** on a shared computer. Press **Continue with ChatGPT** again. Review what OpenAI asks at `auth.openai.com` and return to Studio. The link lasts five minutes. Signing in does not give AMC your old chats.

Choose a model from your account. Each message uses plan allowance. OpenAI receives the instructions, conversation and pictures you send. Some models refuse pictures. OpenAI controls eligibility, usage and answer length. This chat cannot use tools. For work in a folder, choose an AI with a key. For one reviewed text request in the [guided example](A4_FORGE.md#try-one-task-before-asking-for-approval), choose **Sign in with ChatGPT** after saving the job. On a shared computer, clear **Keep me signed in on this computer**. Choose **Connect ChatGPT**, then **Continue with ChatGPT** if the link appears. After signing in, check the model and choose **Review this run**. Read the request before you press **Send and run once**.

With the box checked, AMC saves a renewal token in the [encrypted key store](VAULT.md) for this person and workspace. OpenAI can require sign-in again, including after 30 days without renewal. A locked store, a regulated workspace or clearing the box gives you at most one hour. Signing out of Studio or stopping it ends running chats and drops temporary access. A saved sign-in remains available. After upgrading from the earlier preview, sign in once more.

In **Connections**, open **ChatGPT plan**. Choose **Sign out of ChatGPT**, then **Take it out** to remove the saved grant and end running plan chats here. The guided example offers **Disconnect** beside the model. If OpenAI does not confirm revocation, disconnect AMC in ChatGPT settings too. When offered, **Use another account** replaces the saved registration after a successful sign-in. AMC keeps a local host identifier, the app registration and a hash of the account identity. Another program running as your computer user with the passphrase can open the store. A program with access to your processes can read the temporary access token from the chat process environment. Use separate computer accounts on a shared machine.

The plan route uses the public Responses API with storage disabled and no automatic retries. The signed AMC record stays in your own workspace. Check the provider’s terms and your organization's data rules before sending anything. Start with invented details. See [OpenAI’s registration guide](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), [model and request requirements](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) and [preview limits](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).

## Run the same job again

After a verified reply meets your checks, [save the task in Studio](A4_FORGE.md#run-the-same-task-with-another-example). On Home, open **More** and choose **Try a guided example**. Open **Saved tasks**, select the draft and enter a new fictional example. Make sure you are signed into the account you want to use. A shortcut remembers the connection method and model name. It gives no account access. When you use a one-time API key, enter it again at the final review.

## Use a Claude subscription in Claude

In the [guided example](A4_FORGE.md#try-one-task-before-asking-for-approval), save your draft, then choose **Claude or another chat app · copy by hand**. Select **Prepare a prompt**. Check that it contains only made-up details you may share. Choose **Copy prompt**. In the Windows preview, open Claude or ChatGPT yourself. On a Mac, choose **Open Claude** or **Open ChatGPT**. You decide what to paste. Sign in there, turn off tools and connectors, and paste the prompt into a new chat.

You can select **Check the reply automatically** before you prepare the prompt. Studio shows the rules separately and leaves them out of the copied text. Return to Studio, paste only the fictional reply and choose **Compare here**. AMC checks the wording you chose and highlights possible additions such as dates or amounts. It does not save this reply in the project. The text you copied can remain in your device’s clipboard and the AI company may keep its own chat history.

You control this exchange. AMC cannot enforce the rules in a separate chat or verify what happened there. A pasted reply is self-reported and earns no score, receipt or approval.

## Use Claude or another API

For Chat, a local owner can choose **Paste a key** when connecting an AI. Use an Anthropic API key for Claude. AMC can test and save that key. For a single run in the guided example, select **Claude by Anthropic**. For Claude subscription sign-in, keep authentication in the official Claude app or Claude Code. [Anthropic’s authentication rules](https://code.claude.com/docs/en/legal-and-compliance) explain which credentials can be used by another application. Do not paste a subscription token, password or session cookie into a key field.

In the guided example, **API key · model name suggested** offers an editable example. Check prices and access with the AI company first. Selecting a model here does not test your key or send a paid request. AMC asks for a one-time key only after showing the prompt. Review the example charge. If you see **Price unknown**, check the model name and the rate in your provider account before you send anything. See [how AMC checks prices](NATIVE_PROVIDERS.md#model-catalog-and-cost).

Model names come from the [OpenAI](https://developers.openai.com/api/docs/models/gpt-5.4-mini), [Anthropic](https://platform.claude.com/docs/en/about-claude/models/overview), [Google](https://aistudio.google.com/docs/models/gemini-3.8-flash) and [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing) catalogs checked on 14 December 2026. These are examples and availability can change. For OpenAI API keys, use **OpenAI · Responses** for the suggested model. The older **OpenAI · Chat** connection uses a different output limit that some models reject.

## Watch an installed coding agent

If you have a Claude plan or a ChatGPT plan, sign in to the vendor's coding agent (Claude Code or Codex) and let AMC watch it.
`amc login` starts the vendor's own sign-in command and reads the vendor's own
status answer. It never reads a password, a token, a credentials file or a keychain item. AMC's native agent
(`amc agent-loop run`) uses a provider credential reference or a local model. The separate ChatGPT plan connection is available to local Studio chats and the reviewed Studio draft.

## Shortest path: the start menu

In the project folder, in a terminal:

```bash
amc menu
```

Choose "Watch Claude Code as it works" or "Watch Codex as it works". AMC starts on this machine, asks before it installs the observe-mode hook below, and offers to start the agent in this folder: three answers in all, with no separate signing question. If the agent is installed but signed out, the menu shows "Sign in to Claude Code first" (or Codex) instead; that runs the vendor's own sign-in and returns to the menu. [Your first five minutes](FIRST_FIVE_MINUTES.md) shows each question it asks.

## Steps by hand

```bash
amc login status            # which of Claude Code and Codex are installed and signed in, and the next command
amc login claude            # runs: claude auth login
amc login codex             # runs: codex login

amc init --minimal          # in the project folder; creates the vault and remembers its passphrase (not printed)
amc up                      # starts AMC on this machine (loopback only)
```

In your own terminal, `amc init --minimal` remembers the vault passphrase it creates (the macOS Keychain, service
`amc-vault`, or `~/.config/amc/vault-credentials.json`) and says where; it does not print it. `amc vault passphrase`
sets one you know, and `amc vault forget` removes the remembered copy. Where nothing keeps it (for example with
`AMC_VAULT_REMEMBER=0`), it prints the passphrase once; save it then. `amc connect hooks install` signs the hook, so it
asks `amc connect hooks install signs with the keys of this folder. Open them with the passphrase saved in <location>?` (the default is No; answer `y`).
The hook sends events to this folder's own running AMC, so run `amc up` before you install it.

`amc login status` prints, for each signed-in agent, the observe-mode install command as the next step.

### Claude Code (control: AMC can deny a tool call)

```bash
amc connect hooks install --provider claude-code --mode control --agent default
amc connect hooks status --provider claude-code
claude                      # work as usual in this folder
amc connect hooks health --provider claude-code
```

Control is claimed for the qualified Claude Code release only; see [claude-code-hooks.md](adapters/claude-code-hooks.md).

Control needs Claude Code settings with no enabled plugin and no other hook that can change a tool call. With either present, AMC refuses the session registration and the hook denies every tool call; the install command prints a warning that names the setting. To watch Claude Code without blocking, install observe mode instead, which `amc login status` suggests:

```bash
amc connect hooks install --provider claude-code --mode observe --agent default
```

### Codex (observe: AMC records, it does not control)

```bash
amc connect hooks install --provider codex --mode observe --agent default
codex                       # trust the folder when Codex asks, then run /hooks and trust the AMC hook
```

In Codex, the hook to trust is labelled "AMC records this tool call". `amc connect hooks status --provider codex` prints these steps again.

Codex runs a project hook only after you trust the folder and the hook in Codex. Until then nothing is observed and
AMC says so. Measured on 2026-11-13 with codex-cli 0.167.0 signed in with ChatGPT on macOS arm64: `codex exec` did not
load the project hook before that trust, and once Codex ran the hook AMC recorded the tool call as an observed event.
No Codex release is qualified yet; see [codex.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/adapters/codex.md).

If every Claude Code tool call is denied, or Codex records nothing, see [Troubleshooting](TROUBLESHOOTING.md#first-run-problems).

## What you can claim afterwards

- Claude Code, control mode: tool calls in registered sessions passed AMC's signed decision, and outcomes were observed.
- Codex: the tool calls Codex reported were observed. Nothing was controlled.
- Neither is a certification, and neither says anything about answer quality.
