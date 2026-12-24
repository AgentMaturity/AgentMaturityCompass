---
"agent-maturity-compass": minor
---

Your usual AI answers first in every new chat: in every browser, in the Mac app and in `amc chat`. It is the first AI of the order you keep on the page Connections. In a chat, "Make this my usual AI" puts the AI that answers now in front, and `amc models first` does it for the chats of the terminal. When that AI cannot answer, the next one of your order does, and the new chat says why.

The lists of AIs say more before you choose. In a chat, "All AIs of ..." shows about what a long answer costs, whether the AI reads pictures, and the day its company switches it off. With "Pro" it also shows the price for a million tokens, how much the AI reads at once, and when AMC checked the price. `amc models list` shows every AI this computer can use, from all your companies and the programs on this computer, and words behind it narrow the list.

The web can go on or off in a chat that already runs. Open the menu that shows what the AI may use, and press "The web" or "Only this chat". The change counts from your next message. Before the web goes on, AMC says who chooses the search words. The setting "New chats may look things up on the web" (`amc settings set ai.web on`) makes it your usual choice.

AMC works behind the proxy of a firm. `amc up` takes `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and `NODE_EXTRA_CA_CERTS` from your shell, and chats in the browser use them. So do `amc chat`, `amc ask`, `amc review`, `amc models list`, `amc usage --left` and the test of a key. A ChatGPT plan does not work behind a proxy yet, and AMC says so before anything goes out. Programs on this computer, such as Ollama, are still asked directly. When AMC cannot use the proxy, it sends nothing and says why.

AMC shows what is left at OpenRouter and DeepSeek. Open the AI on Connections and press "What is left?", or type `amc usage --left`. The other companies do not tell AMC, so AMC leads to their own page and never guesses. The sheet "Which AI should answer?" says which plans work.

Another AI can take over by itself when yours does not answer. Tick the companies in the settings under "When my AI does not answer, go on with", or type `amc settings set ai.fallback openai gemini`. The next AI in your order then gets the chat without a question, and the chat says who did not answer and who did. Without a tick AMC asks you, as before. It also asks when the words of the chat would leave this computer for the first time, and after a key was refused.

The menu "Which AI should answer?" holds your own AIs in your own order, also several of one company. Open an AI on Connections to put it into the menu or to take it out, and to give it a name of your own. The real name always stands below, and no AI and no record gets your name for it. When you choose an AI for texts, research, code, data or plans on Connections, a button for it stands above the first question of a new chat.

AMC records which model answered. The company can answer with another model than the one you asked for. With "Pro", both names stand below the answer and on the page of the agent, and `amc agent-loop verify` lists them. AMC says whose word the name is, and when a company gave none. When a company says that it will switch a model off, Connections and the page of the agent warn you.

AMC counts which AI works best for you. "Which AI works best for me?" on Connections, with "Pro", shows for each AI how many answers you got, how many failed, how long you waited, what it cost, and how often you took its answer when two AIs answered. The numbers come from the signed records of your own chats. AMC names no winner. `amc usage --by model` shows the choices of the whole workspace.

When a plan or an AI has nothing left for now and its company named a time, press "Go on when it is free again" in the chat. The question goes out once more at that time, as long as the chat stays open. "Do not wait" ends it.

freeze-exception: SH-UI - `amc models first` Choose the AI that new chats begin with, for example: amc models first anthropic claude-opus-5-6.
