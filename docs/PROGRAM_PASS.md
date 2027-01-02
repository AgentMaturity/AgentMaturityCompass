# Let a program of your own read from AMC

With a pass, a small program of yours reads scores, records and what runs now from AMC. It needs no sign-in, and it cannot change anything.

## Make a pass

In a terminal, in the folder where AMC works. The file goes into your home folder, and only you can read it:

```
(umask 077; amc pass make --name report --days 30 > ~/report.pass)
```

In AMC, an owner opens **Connections**, switches to **Pro** and presses **Let my program read**. AMC asks for your password once.

AMC shows the pass once and keeps only its fingerprint. Keep it in a private place, like a password. A pass holds for up to 90 days. Without `--days` it holds for 30.

Your program reads the file and sends the pass in the header `x-amc-program-pass`. For `curl`, write the whole header into
a file. In the command itself, other programs of this computer could read the pass:

```
(umask 077; printf 'x-amc-program-pass: %s\n' "$(< ~/report.pass)" > ~/report.header)
curl -H @"$HOME/report.header" http://127.0.0.1:3212/api/v1/score/latest
```

| Command | What it does |
|---|---|
| `amc pass make --name report` | Makes a pass and prints it. `--json` prints one object |
| `amc pass list` | Shows each pass, how long it holds, and when it was last used |
| `amc pass end report` | Ends a pass at once |

Only an owner makes and ends passes. The folder needs an owner's account first (`amc account`). An AI agent cannot do it: AMC refuses in a folder in agent mode, and when another assistant started the command. When AMC keeps the passphrase of the folder, it asks before it signs.

A pass that an owner made in AMC ends with that owner's account, and when that person is no owner any more. A pass from a terminal belongs to the computer: end it with `amc pass end`. After you put a folder back from a backup, look at `amc pass list`: a pass that you ended after the backup works again.

## What it can read

| Address, after `/api/v1/` | What it holds |
|---|---|
| `score/latest`, `score/run/<number>`, `score/report/<number>` | One score |
| `score/history`, `score/runs`, `score/compare` | Earlier scores, and two of them side by side |
| `evidence/records` | The list of records, with one plain sentence for each |
| `evidence/records/<number>`, `evidence/records/<number>/check` | One record without its text, and whether its signature matches |
| `runtime/now` | What runs now |
| `score/status`, `evidence/status` | Whether these two parts of AMC answer |

`GET` and `HEAD` work. Everything else is refused, also what a person who may only look can open: chats, settings, "About you", exports and keys. A program sees the names of agents and tools in the records. It does not see who changed an account. When somebody wrote why they stopped AMC, it sees these words.

## Use it from a web page

Name the page by its full address when you make the pass. Repeat `--from` for more pages, up to 10.

```
amc pass make --name board --from http://localhost:5173
```

```js
const answer = await fetch("http://127.0.0.1:3212/api/v1/score/latest", { headers: { "x-amc-program-pass": pass } });
```

- A star is not possible. A page that is not on this computer needs an address with `https`.
- Such a page can use only this pass. AMC refuses it together with a sign-in, and refuses everything that would change something.
- Everybody who can open the page can read the pass in it. Name only pages that you alone open, and give the pass few days.

## When AMC refuses

| AMC says | What to do |
|---|---|
| "AMC does not know this pass." | Check that the whole pass arrives in the header `x-amc-program-pass` |
| "This pass has ended." | Make a new one. It also ends when the owner who made it has left |
| "Send the pass alone" | Leave out the cookie, the key or the other pass |
| "This pass does not name the web page that uses it." | Make a pass with `--from` and the address of the page |
| "Others in your network could read this pass here." | Use it on the computer where AMC runs, or reach AMC through HTTPS |
| "CORS origin denied" | No pass that still works names this page, or it asked for more than reading |
| "The list of passes does not match its signature" | Somebody changed `.amc/program-passes.json`. Move it and its `.sig` file to another folder and make new passes |

Making and ending a pass stand in the signed record: who, the name, the pages and the last day. The time of the last use is a note without a signature.
