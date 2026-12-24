# Your chats

This page says how you sort your chats and find them again, what ends a chat, and where AMC keeps your order.

## Put a chat away and bring it back

Open the menu of a chat (the three dots) and choose **Put it away**. The chat leaves the list. Nothing in it changes, and it does not end. The next message brings it back by itself, also when you write it in another window or in the terminal. A chat that waits for your yes stays in the list, so that no question gets lost.

**Put away** at the end of the list shows these chats. **Bring it back** puts one into its old place.

**Close for good** ends a chat. Nobody can write in it again. You can still read it: it stands under **Put away**, below **Closed for good**. A finished chat that holds only words has the button **Go on in a new chat**. AMC then copies the words into a new chat, and the old one stays as it is.

AMC takes 256 chats that are not closed. A chat that you put away counts among them. To make room, close chats for good.

## Where AMC keeps your order

One file for each account, in the AMC home folder (`AMC_HOME`, or `~/.config/amc`): `state/chats/<account number>.json`. It holds the number of each chat that you put away and how many messages it had then. No name and no words are in it. The file is not signed, because your order says nothing about the work. A signed record of a chat never changes when you sort your list.

The file holds 2,000 marks at most. Without an account on this computer, or when you open AMC from another computer, your browser keeps your order.

## For programs

| Request | What it does |
| --- | --- |
| `GET /api/v1/chats/marks?agentId=` | Your marks, and how many chats with this agent are closed for good |
| `POST /api/v1/chats/marks` | Changes up to 200 chats: `{"chats":{"<number>":{"away":3}}}`. `away` is the number of messages the chat has now, `null` brings it back |

Only an owner or operator who signed in at this computer can use these addresses, and only for their own list. Changes need the proof of the open page, as all changes in Chat do.
