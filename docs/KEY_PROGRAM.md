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

You can write the company in place of the name of its key, as in `amc credentials ask anthropic`. AMC then says which name it takes. Where an owner named another address for that company, it is the name of the key for that address.

AMC starts the program once, tests the key at its company, and then remembers the program in the place of the key. An older key that AMC kept under this name goes away. If the program gives no key, or the company refuses it, nothing changes.

The program and the company can take a while. So AMC looks again in the moment it writes. When somebody saved or removed a key under this name in the meantime, nothing changes. AMC tells you, and you choose again. On the page, nothing changes either when your sign-in as an owner ended in the meantime. Sign in, then choose again.

`amc credentials list` shows which program AMC asks. To go back, save a key as usual, or take the name out with `amc credentials unset`.

## What happens when a key is needed

- AMC starts the program with your rights, outside the fence and without a shell. Your words are passed on as they are.
- It waits at most 30 seconds, and takes the first line of the answer. It passes on nothing else that the program writes.
- The key stays in memory until that part of AMC ends. Each chat asks again when it starts, so your program may ask you to unlock it more than once a day.
- If no key comes, nothing is sent. The chat says so, and your words are kept.

## Which programs AMC accepts

AMC looks for the program when you set it up, and remembers its whole path as it is written. Right before each start it looks where this path leads now, and starts that file. So a link that an update moves, as Homebrew does, keeps working. The program reads the written path as its own name. A script that begins with `#!` reads the path of the file that AMC starts.

AMC does not accept a program that an AI could change: one that stands in the folder where your AIs work, or whose path passes a link in that folder, also when the link leads out of it again.

For a program of your own, AMC also reads each word as one path from your home folder, and the part of a word after an equals sign as another. It refuses a word that names something in the folder where your AIs work. A word without a slash that names a folder there is accepted, because it can be the name of a project. The refusal says which word AMC read as which place. When the word is the name of an entry, write the entry in another way. When it is a file, name one that stands outside the folder. AMC does not look at what your program itself reads or starts.

AMC looks when you choose the program, and again right before each start: for a chat on the page or in the terminal, for a test of the key, for the key of a tool program and for the gateway. It takes the folder where the AIs work at that moment. Where there is no such folder, it does not accept a program below a folder that holds `.amc`.

When AMC does not accept the program any more, it does not start it, and nothing is sent. A chat whose AI needs the key says that your password program gave none, and its record holds the reason. A tool program that needs the key does not start. To read the reason yourself, press **Test the key** under **Connections**, or run `amc credentials ask` again.

The choice stands in AMC's encrypted key store. A variable, a `.env` file or a settings file in a folder cannot name a program. The record of the workspace has a row that shows who chose which program for which key. That row holds a fingerprint of the words, not the words.

## Good to know

- Bitwarden is open for AMC only when `BW_SESSION` is set where AMC starts. If you use 1Password with a service account or with Connect, set `OP_SERVICE_ACCOUNT_TOKEN`, or `OP_CONNECT_HOST` and `OP_CONNECT_TOKEN`, where AMC starts.
- A key in the environment of AMC still goes first. AMC tells you when that is the case.
- The program gets only some names of your environment: the usual ones, such as `PATH`, `HOME` and your language, and the settings of 1Password, Bitwarden, pass, GnuPG and your desktop. A chat on the page hands on fewer settings: `OP_ACCOUNT`, `BITWARDENCLI_APPDATA_DIR`, `PASSWORD_STORE_DIR` and `GNUPGHOME`.
- In `PATH` the program gets only the folders in which AMC would accept a program. So a script finds no `node` and no helper in the folder where your AIs work, for example in `node_modules/.bin`, and takes the next one in `PATH`. When there is none, the script ends without a key, usually with code 127.
- AMC takes the names that open a password store out of the environment of what it starts for an AI, such as a command, Git, a tool program or another agent: `BW_SESSION`, `BW_PASSWORD`, `BW_CLIENTID`, `BW_CLIENTSECRET`, `OP_SERVICE_ACCOUNT_TOKEN`, `OP_CONNECT_TOKEN` and every name that begins with `OP_SESSION`.
- AMC's key store saves nothing under these names and answers for none of them. When a value still stands there, `amc credentials list` says so, and `amc credentials unset` removes it.
- A tool program that needs one of these names gets only a value that you give it yourself. Save the value under another name, for example with `amc credentials set MY_OP_TOKEN`, and name that one in `amc mcp add`: `--env-ref OP_SERVICE_ACCOUNT_TOKEN=MY_OP_TOKEN`. Or add the program on the page **Connections** and write the value there.
- Your password program gets these names as they are where AMC starts: in the terminal, and on the page when you set up or test a key.
- A chat on the page has a program of AMC of its own, and that one asks for the keys of the chat: the key of its AI and those of its tool programs. When one of these keys comes from Bitwarden, it gets `BW_SESSION`. When one comes from 1Password, it gets the names of 1Password, also `OP_CONNECT_HOST`. When one comes from a program of your own, it gets all of them. Otherwise it gets none. AMC looks at this when the chat starts.
