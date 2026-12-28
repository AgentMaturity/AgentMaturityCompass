# What leaves this computer

AMC sends nothing to its maker. It looks for a new version by itself only when you chose that. Your chats, records, keys and settings lie on this computer. What goes out goes to the places that you set up.

Open **Settings**, choose **Privacy and history**, then **Show it** (`/console/leaves`). In a terminal, type `amc leaves` in the folder of the workspace.

## Ways out

The page reads each way as it is set up at this moment:

| Way | What goes there |
| --- | --- |
| The AIs you use | What you write in a chat, the files you add and what its tools read. AMC names the companies that have a key, and ChatGPT when you signed in to it. When an owner gave a company another address, for example a server of your firm, AMC names that address, and the words go there. A plan under **Schedules** asks the AI of the plan at its times. |
| Pictures from OpenAI | The words for a picture, when you press **Make the picture** in a chat. This needs a key of OpenAI and works only at the address of OpenAI itself. |
| Sites that agents may reach | What an agent asks for, with a tool or with a command inside the fence. A command that you type yourself with `!` in a terminal chat reaches the same sites and no other. The signed rules name them. |
| A search service for agents | The words that an agent searches for, when an owner chose who searches and the signed rules let agents use it. They go to Claude or OpenAI with your saved key, or to the server that the owner named. |
| Pages that you paste | AMC asks the site for a page when you paste its address into a chat and say yes. Sites on your own list need no yes. An owner switches this on. |
| Tool programs | What an agent asks a tool program on another computer. A program on this computer can send things on, and AMC does not see that. |
| Sign-in at a tool program | You sign in on the page of the service. AMC asks the service, and the sign-in that it names, for a pass and renews it before it runs out. |
| Other AI programs | A task that the AI of a chat hands to a program on this computer, each time with a yes. An owner signs which programs may take one ([Helpers](HELPERS.md)). AMC does not see what such a program sends on. |
| Your branch to GitHub or GitLab | The commits of a branch, when an owner sends it with **Send my branch** or `/pr send`. Your own Git first asks the server which of them it has, by their numbers, and then sends them, with its own sign-in. The owner reads the server and the repository first ([Send your branch](AGENT_LOOP_CONTINUITY.md#send-your-branch)). |
| Messages | Short messages to the places under **Connections**, for example Slack, when a decision waits or an answer is ready. They hold no words of a chat. |
| Traces for your own monitoring | Which agent did what, and when. They are off until `AMC_OTEL_ENABLED` switches them on ([Observability](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/OBSERVABILITY.md)). |
| A database for the records | The records of the workspace, when you keep them in your own Postgres. Without one they lie in the folder of the workspace. |
| A second signer | The fingerprint of what it signs. AMC signs on this computer until you set up another signer ([Notary](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NOTARY.md)). |
| Skills and add-ons from an address | Nothing until you take one from an address. AMC then asks that address. |
| Trying the way out | Nothing until a person presses **Try it** at the network of a company. AMC then asks the address of the AI that the person chose. It sends no key and no words. |
| A newer version of AMC | Nothing until a person presses **Look for a newer version** or types `amc update`. AMC then asks github.com for the number of the newest version. For somebody who chose **Once a week** at **Tell me about a new version**, AMC asks by itself, at most once in seven days on this computer. The request says nothing about the computer. |

**Only when you ask** means that nothing goes out by itself. When the computer names a proxy, the line about the AIs says that your words go through it.

**Not known** means that AMC could not read this way now. It never means that nothing goes out.

## Reach only the AIs

An owner can switch on **Reach only the AIs** in Settings, under **Privacy and history**. In a terminal, type `amc settings set privacy.only-ais on` in the folder of the workspace. AMC then refuses sites, tool programs on other computers, messages, traces, add-ons from an address and the look for a newer version, and it writes down each refusal. The switch counts for everybody in the workspace. AMC asks a second time before it goes off again.

These ways stay open:

- the AIs, and the gateway of AMC that leads to them
- a second signer, which gets fingerprints and no words. Without it no record gets a signature
- your own database for the records, when you set one up
- a program on this computer that takes a task from an AI
- the address of an agent that you test yourself, and what you start by hand in a terminal, for example a copy in cloud storage

An agent that goes to its AI through the proxy of AMC is refused too, because AMC sees only the name of the site there. Programs beside AMC still go out on their own, as the last part of this page says.

The value stands in the signed file `.amc/ops-policy.yaml` (`opsPolicy.onlyAis`). When the signature of this file does not verify, AMC cannot know what an owner wants, and it refuses the same ways. An owner looks at the file and signs it again with `amc ops sign`.

## What went out

Below stands what went out in the last 30 days: the place, how often, how often AMC refused it, and when it was last. AMC counts this from its signed records and checks each signature first. A record names the place and not what was sent there. An AI on this computer is not in the list. An add-on that you took from an address a try of the way out and a look for a newer version are not counted there either.

## Who sees what

Everybody who may open the console sees which ways are open, also before there is an account. Only an owner sees the names of the places. Only owners and auditors see what went out, because it also tells about the chats of others. In a terminal, `amc leaves` answers a person and not an AI.

AMC shows only the name of a computer or a company. It never shows a key, a header or a whole address.

## What AMC does not see

Programs beside AMC send on their own, for example Claude Code or a tool program on this computer. When AMC watches such a program, it records what the program reports and does not carry its words. What an AI company keeps is up to that company.

## For programs that use the API

`GET /api/v1/leaves` answers the ways out, and `GET /api/v1/leaves/went` answers what went out. `amc leaves --json` prints both.
