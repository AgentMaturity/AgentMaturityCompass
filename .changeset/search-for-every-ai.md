---
"agent-maturity-compass": minor
---

Every AI that uses tools can search the web with a SearXNG server that an owner names: on Connections under **Web search** (Pro), or as the setting `web.search`. "The web" is then there for these AIs in a new chat, as a chat with this one tool and no file, and a chat with a folder has the search as one more tool. The signed tool rules still have to name the site, and each search asks first, as House rules say. The menu says what is missing. `web.results` and `web.wait` set the number of results and the seconds, and results from closed sites never reach the AI. `amc chat` and `amc agent-loop run` use the same service when no `--web-search-searxng` is given.

`POST /api/v1/a4/connections/keys` gives the state of the service with `status` and has a new action `search-test`. The chat options mark an AI that searches this way with `web.service`.
