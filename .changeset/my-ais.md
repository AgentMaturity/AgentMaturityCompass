---
"agent-maturity-compass": minor
---

Your usual AI answers first in every new chat: in every browser, in the Mac app and in `amc chat`. It is the first AI of the order you keep on the page Connections. In a chat, "Make this my usual AI" puts the AI that answers now in front, and `amc models first` does it in the terminal. When that AI cannot answer, the next one of your order does, and the new chat says why.

The lists of AIs say more before you choose. In a chat, "All AIs of ..." shows about what a long answer costs, whether the AI reads pictures, and the day its company switches it off. With "Pro" it also shows the price for a million tokens, how much the AI reads at once, and when AMC checked the price. `amc models list` shows every AI this computer can use, from all your companies and the programs on this computer, and words behind it narrow the list.

The web can go on or off in a chat that already runs. Open the menu that shows what the AI may use, and press "The web" or "Only this chat". The change counts from your next message. Before the web goes on, AMC says who chooses the search words. The setting "New chats may look things up on the web" (`amc settings set ai.web on`) makes it your usual choice.

AMC works behind the proxy of a firm. `amc up` takes `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and `NODE_EXTRA_CA_CERTS` from your shell, and chats in the browser use them. Programs on this computer, such as Ollama, are still asked directly. When AMC cannot use the proxy, it sends nothing and says why.

AMC shows what is left at OpenRouter and DeepSeek. Open the AI on Connections and press "What is left?", or type `amc usage --left`. The other companies do not tell AMC, so AMC leads to their own page and never guesses. The sheet "Which AI should answer?" says which plans work.

freeze-exception: SH-UI - `amc models first` Choose the AI that new chats begin with, for example: amc models first anthropic claude-opus-5-6.
