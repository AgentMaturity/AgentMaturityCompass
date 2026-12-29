# Let an AI work in a folder

The AI can read the files of one folder, change them and run commands there. You decide what it may do without asking you. Begin with a folder that has a copy somewhere else.

## Start

**In the browser.** Open a terminal in the folder and type `amc account`. AMC asks whether it should start here, and opens the page for your account. With an account, `amc up` is enough. Then open **Chat**. The button below the box says what the AI may use. If it says **Only this chat** or **The web**, press it and choose **A folder**.

**In a terminal.** Go to the folder, type `amc chat` and choose an AI. In a new folder it may read files and asks before changing one. For an older folder, use `/rules` to [review what it may do](GIVE_RULES.md#review-the-rules-after-an-update).

Write the job as you would to a colleague, for example: “The date in notes/menu.md is wrong. Find the right one in notes/plan.md and correct it.”

## Choose how much it asks

In the browser, press **Way of working** below the box.

| Way | What the AI does |
| --- | --- |
| **Ask as usual** | It reads without a question and asks before each change |
| **Small changes without a question** | It changes files by itself. All else still asks. In a folder with more than one owner, an owner allows this first |
| **Plan first, change nothing** | It reads, shows you a plan and stops |
| **Only read** | It looks around and answers |

In the terminal chat, `/mode` changes the way.

Under a plan, **Do it** begins the work, and the AI still asks before each change. **Do it, and all small changes** lets it change files by itself in this chat. You see the second button when you are the only owner here, or once an owner allowed small changes for this folder. A folder for regulated work has no such button. [What small changes are](APPROVALS.md#let-small-changes-run-without-a-question).

When the AI asks, read the exact step. Press **Yes, once**, **No**, or **No, because …** and say what it should do instead. **Yes, for this chat** covers the same command until the chat ends. **Always, in this folder** makes a rule for it, and **Yes, and tell it …** gives the AI a sentence with your yes. In the terminal chat, the line under the question names every key that works, and `?` explains each one. [More about approvals](APPROVALS.md).

## Commands

In a new folder, commands are off. When the AI needs one, it shows you the command in the chat. An owner presses **Let agents run commands here…**, reads what changes and signs. On the page, AMC asks for the owner's password each time. The chat goes on, and AMC asks you before the command runs.

In the terminal chat, type `f`. If you work alone, one paper says what changes, also that your own yes is enough from then on. You sign it with `y` and need no account. AMC asks you once more before the command runs. Where more people work, and in a workspace from `amc init --regulated`, an owner opens commands on the page.

When AMC offers `l`, read the extra rules first. This choice also lets commands that just look around run without asking, such as `git log -5`. Type `/allowed` to see what the rules allow.

You can also switch commands on before you begin:

- **In the browser**, an owner opens the menu under the initials, chooses **Settings**, then **What an AI may do**, and presses **Let agents run commands**.
- **In a terminal**, type `amc menu` in the folder and choose **Set up file edits and commands**. AMC says what changes and asks for a passphrase and an owner account.

AMC runs commands inside a fence: they can change this folder and cannot reach the internet unless an owner allows a site. On Windows there is no fence yet, so AMC does not switch commands on there.

When a command could not reach a web site, the chat says so under the answer. An owner presses **Open the site…**, reads the name of the site and signs. The AI then tries again in the same chat. All other sites stay closed.

The first time the AI wants to make a commit and Git does not know your name in the folder, the question says so. **Commit under your name…** shows the name and the address from your own Git settings. Press **Use this name**, and commits in your chats carry it. In the terminal chat, type `c`. You change the name in **Settings**, under **Your name in commits of an AI**. `amc settings reset code.chat-name` takes it back.

## Web pages

In a new folder, all web sites are closed. When the AI needs a page, it shows you the address in the chat. An owner presses **Open this site here…**, reads what changes and signs. The chat goes on. AMC asks you before each page and shows its whole address, because an address can carry words out of your folder. All other sites stay closed.

If you work alone, tick **My own yes is enough to open web pages**. Without it, two people have to say yes. In the terminal chat, `f` opens the site, and the paper says that your own yes is enough. A yes that you signed on the page counts in the terminal too.

A question can say “AMC only tries this out here, so the page would not open.” Then a yes would not reach the internet. **Open web pages here…** changes that, once an owner signs. AMC then asks about the page again.

## A folder beside this one

The AI works in one folder. When it needs to read something in another one, it shows you that folder in the chat. An owner presses **Let it read there…**, reads what changes and signs. The chat goes on. The AI can read and search in that folder and changes nothing there. Your home folder as a whole and files that usually hold keys stay closed.

In the terminal chat, type `f` at the question. With `/add-dir ../api` you open a folder before the AI asks. `/add-dir` alone shows the open folders and how you close one. After that, `@../api/port.txt` in a message sends the words of this file along. A picture or a PDF goes along only from the folder of the chat.

## See what changed, and take it back

| | In the browser | In the terminal chat |
| --- | --- | --- |
| See the changed lines | **What changed** under the answer | `/diff` |
| Put the files back | **Put back** or **Put all back** on that page | `/rewind` |
| Go back with the chat too | **Put all back**, then **The files and the chat** or **Only the chat** | `/rewind 3`, then `both` or `chat` |
| Put back one file | **Put back** beside the file | `/rewind notes.txt`, or `/rewind 3 notes.txt` |
| See and stop a command in the background | The line under the last answer, such as **1 command runs in the background** | The AI lists and stops them when you ask |
| Run your tests | **Run my checks** on that page. In a folder without checks, **Pro** shows it, and AMC looks for some | `/checks` |
| Commit | **Commit these files…** | `/commit` |
| Prepare a pull request | **Prepare a pull request…** on that page | `/pr` |
| Send your branch to GitHub or GitLab | **Send my branch…** on that page | `/pr send` |

In Simple, the last two stand behind the line **Send your work to GitHub or GitLab**. Press it to open them.

In the terminal chat you can also go on from an earlier answer. `/fork 3` starts a copy of the chat that ends after answer 3, and your files stay as they are. The first chat stays as it is, and `/fork cancel` goes back to it.

Putting back covers the files that the AI changed with its own file tools. It does not undo what a command did.

AMC sends your branch when an owner presses that button. You read the server, the owner, the repository and the branch first. Then you give your password, or type `send` in the terminal. After that the page names the server, the repository, the branch and its latest commit. An AI cannot start this. [How AMC sends a branch](AGENT_LOOP_CONTINUITY.md#send-your-branch).

## Work in a copy of the folder

Let a chat try something while your own files stay as they are, or let two chats work side by side, each in a copy of its own. In a folder from an earlier AMC, [review the working rules](GIVE_RULES.md#review-the-rules-after-an-update) first. The folder needs Git and at least one commit. If it has no Git yet, open a terminal in the folder and type `git init`. Then make a first commit. On Windows AMC does not offer this yet.

| | In the browser | In the terminal chat |
| --- | --- | --- |
| Start a chat in a copy | **What it may use**, then **A copy of the folder** | `/worktree`, or `/worktree new-prices` with a name of your own |
| Bring its changes into your folder | **What changed**, then **Take the changes over…** | `/worktree take` |
| Keep its changes on a branch | **Commit these files…** on that page | `/commit` |
| Remove the copy | **Remove the copy…** on that page | `/worktree remove` |

On the page, the last three steps need the password of an owner.

The copy starts from the last commit, on a Git branch of its own such as `amc/new-prices`. Your open changes stay in your folder. In a copy the AI reads, searches and changes files, and it asks you as usual. **Small changes without a question** counts there too. It runs no commands, tool programs or helpers there. Your checks and a pull request need a chat of the folder itself. On the page you can choose a [set-up](HELPERS.md#save-a-set-up-under-a-name) for such a chat. A set-up without files takes the chat out of the copy, and AMC says so.

Taking over puts the changes into your folder as open changes. You look at them and commit them as you like. When there are several files, the page shows a tick at each one. Take the tick away, and the file stays in the copy. AMC offers it again the next time. What your folder holds already, with the same words, is no change for it. When your folder changed in the same places, AMC changes nothing and names the files. A file that usually holds keys, such as `.env`, stays in the copy.

AMC removes a copy only when every change in it is in a commit, or you took it over into your folder, or your folder holds the same words. Before you say yes, AMC names the files that your folder holds with other words by now. A file that Git leaves out, or that usually holds keys, keeps the copy until you move or delete it. The branch stays, and `git merge amc/new-prices` still brings its work in. You can read the chat afterwards, and it does not go on. A folder holds 20 copies at most. The copies lie in `.agents/copies`, and Git leaves that place out.

## Let the AI look at a picture

Name the picture that lies in the folder, for example "look at shot.png". The AI reads it with its file tool, and AMC sends the picture with the next request. A picture that a tool program gives back goes the same way.

A picture can have up to 5 MB: PNG or JPEG, and WebP or GIF where the AI company takes them. An AI that cannot look at pictures is told so, and the chat goes on without it. In the list of AIs, **Reads pictures** marks the ones that can. For an AI on this computer the mark comes from Ollama, LM Studio or llama.cpp. A file that is closed to the AI stays closed.

## Tell the AI how you work here

Write a file `AGENTS.md` in the folder: how to test, what to leave alone. The page **What this folder tells the AI** helps you write it. Find it with **Find** at the top. AMC also reads `CLAUDE.md`. In the terminal chat, `/instructions` shows what the AI gets. AMC reads these files only in a folder that you trust. `amc trust workspace` asks you.

## Read on

- [Folder instructions](FOLDER_INSTRUCTIONS.md)
- [What an AI may do](GIVE_RULES.md), and how to make it stricter
- [Approvals](APPROVALS.md): what a question tells you
- [The fence around commands](SANDBOX.md)
- [Changes, rewind, checks and commits](AGENT_LOOP_CONTINUITY.md#see-what-a-chat-changed)
- [Have a change reviewed](REVIEW.md) with `amc review`
- [Helpers](HELPERS.md): let several AIs look at once
