# A key from your password program

AMC can ask your own password program for the key of an AI company, and keep no key itself. It knows 1Password, Bitwarden, pass and the Keychain of a Mac, and it can start another program that you name.

## Set it up

On the page: open **Connections**, then **Your AIs**, then **Ask my password program each time**. Choose the company and the program, write the name of the entry, and confirm with your password. Only an owner of the workspace with an account at this computer can do this.

In your own terminal:

```
amc credentials ask ANTHROPIC_API_KEY --from 1password op://Private/Anthropic/credential
amc credentials ask OPENAI_API_KEY --from bitwarden OpenAI
amc credentials ask OPENAI_API_KEY --from pass ai/openai
amc credentials ask OPENAI_API_KEY --from keychain "OpenAI key"
amc credentials ask FIRM_AI_API_KEY --from own /usr/local/bin/my-key firm-ai
```

AMC starts the program once, tests the key at its company, and then remembers the program in the place of the key. An older key that AMC kept under this name goes away. If the program gives no key, or the company refuses it, nothing changes.

`amc credentials list` shows which program AMC asks. To go back, save a key as usual, or take the name out with `amc credentials unset`.

## What happens when a key is needed

- AMC starts the program with your rights, outside the fence and without a shell. Your words are passed on as they are.
- It waits at most 30 seconds, and takes the first line of the answer. It passes on nothing else that the program writes.
- The key stays in memory until that part of AMC ends. Each chat asks again when it starts, so your program may ask you to unlock it more than once a day.
- If no key comes, nothing is sent. The chat says so, and your words are kept.

## Which programs AMC accepts

AMC looks for the program once, when you set it up, and remembers its whole path. A program inside the workspace is refused, because an AI could change it there.

The choice stands in AMC's encrypted key store. A variable, a `.env` file or a settings file in a folder cannot name a program. The record of the workspace shows who chose which program for which key. It holds a fingerprint of the words, not the words.

## Good to know

- Bitwarden is open for AMC only when `BW_SESSION` is set where AMC starts.
- A key in the environment of AMC still goes first. AMC tells you when that is the case.
- The program gets your usual environment without the keys that AMC knows, and with the settings of 1Password, Bitwarden and pass.
