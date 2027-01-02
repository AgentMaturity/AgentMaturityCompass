---
"agent-maturity-compass": minor
---

A tool program (also called an MCP server) that is saved only for you works in every folder of yours. You add it once, and each folder asks you once before its agents may use it. `amc mcp review <name>` shows the tools and asks, without its settings being typed again. The same command looks at a program that was copied from another assistant, or that changed since your yes. `amc mcp list` says for each one whether this folder allows it. A yes in one folder no longer takes away the yes of another.

Adding one takes a short line: `amc mcp add notion` for a service that AMC knows (Notion, Linear, GitHub, Sentry, Stripe, Microsoft Learn, DeepWiki), `amc mcp add wiki https://…` for another one, `amc mcp add notes -- node server.mjs` for a program, or `amc mcp add --from` with the text from the web page of a service. When a service wants a sign-in, AMC shows the address for your browser and goes on to the tools. `amc mcp login` and `amc mcp logout` do the same later. `amc mcp test` says for each one whether it works, and why not. A key in the line is refused, with the way to save it.

A tool program that you allowed is on in that folder, and `amc chat` starts it by itself. `amc mcp off <name>` and `amc mcp on <name>` switch it without a new question, and `amc chat --no-mcp` starts one chat without any. When one does not start, the chat goes on with the others and says which one is missing. It stays out of the rest of that chat, so the next question does not wait for it, until `amc mcp test <name>` or **Try it** works. With `amc mcp on <name> --must` the chat does not start without it. A chat keeps the tool programs that it began with.

Inside the chat of the terminal, `/mcp` lists your tool programs. `/mcp off`, `/mcp on`, `/mcp test` and `/mcp login` with a name do there what the commands do outside. After a switch the chat goes on in a copy, and the first one stays as it is. `/mcp details` shows what `/mcp` showed before.

The chat of the page has them too. The box that sets how the AI works in a chat shows one switch for each tool program that this folder allows, and the ones that are on come along by themselves. A request says "Use delete_note of notes", on the page and in the terminal. Tool programs stay out of a private chat, because AMC keeps the record of their work.

Connections has a list of your tool programs. You see what each one may do, try it, look at its tools again, switch it on or off for new chats, or remove it. `amc mcp remove` now takes away the tools of the program in this folder and your sign-in too, and names the saved keys that stay.

You can add one there too, without the terminal: a service from the list **Ready to use**, an address, a program on this computer, or the text from the web page of a service. The page shows the whole start before your password, and then each tool in the program's own words, with a warning when AMC's scan found something. You tick the ones to allow, and see for each kind whether AMC asks you, asks two people, or does not call the program. In the terminal, `--tool list_notes:READ_ONLY` gives one tool its own kind.

A service that wants a sign-in has the buttons Sign in and Sign out on its page. AMC shows the rights that the service asks for and a link to its sign-in page, waits, and goes on to the tools by itself. The window of the service now says whether the sign-in worked.

When a tool program changes after your yes, you see the old and the new words of each changed tool side by side before you decide again, on its page and with `amc mcp review <name>`. `amc mcp uses <name>` and the button **What it did** count the last 30 days from the signed record: how often each tool was used, how often somebody said no, what a rule stopped, and how often the program had changed or did not start.

Bring the tool programs you already use. `amc mcp bring` and the page **Bring your things** copy them from Claude Code, also the ones of the open folder, from Codex after you let AMC ask it, and from the `.mcp.json` of a folder that you trust. Each one is off until you allow its tools, and no value of a key is copied.

**Give agents a tool** on the Connections page now does it. Choose a folder with **Only read** or **Read and save**, or a web address, look at the lines that change, and sign them with your password. **Take this place away** works the same way.

A chat with 20 or fewer tools from your tool programs now has them from the start, so small AIs can use them without a search. The page of one tool program has **Time and loading** under **Pro**: how many seconds a call may take, and whether its tools are always there or loaded when needed.

Take what a tool program offers into your message. In the terminal chat, `/notes:weekly` fills in a request that the program prepared, and `@notes:` with the Tab key lists its pages. In the chat of the page, both stand behind the plus and behind `/` and `@`. The look at the tools asks once whether your AI may read those pages, and `amc mcp add` and `amc mcp review` have `--pages` for it.

freeze-exception: SH-UI - `amc mcp review` Look at the tools of a saved MCP server and allow them in this folder, also after it changed.
freeze-exception: SH-UI - `amc mcp login` Sign in to the service behind a saved MCP server, in your browser.
freeze-exception: SH-UI - `amc mcp logout` Forget the sign-in for a saved MCP server on this computer; works without a network.
freeze-exception: SH-UI - `amc mcp test` Start the MCP servers that this folder allows, or one of them, and say which work and why one does not.
freeze-exception: SH-UI - `amc mcp on` Start a saved MCP server with each new chat in this folder; with --must a chat does not start without it.
freeze-exception: SH-UI - `amc mcp off` Stop starting a saved MCP server with each new chat in this folder; your yes to its tools stays.
freeze-exception: SH-UI - `amc mcp uses` Count what an MCP server did in this folder in the last 30 days, from the signed record.
freeze-exception: SH-UI - `amc mcp bring` Copy the MCP servers that you use in Claude Code, Codex or this folder's .mcp.json, each off until you allow its tools.
