---
"agent-maturity-compass": minor
---

Two folders can be open in one browser, each with its own sign-in. The cookie of a sign-in now carries the folder in its name: `amc_session_` and ten letters. The cookie of an older version still counts in the folder that made it, so nobody is signed out. A program that reads the cookie of `POST /auth/login` by its exact name has to take the new one. Behind the shared server the names stay as they were.

Your profile says which sign-in is which: "Chrome on this computer", "Safari on another computer". `amc account` says who you are and how many sign-ins you have open. `amc account --sign-out` ends all of them, in every browser.

Everybody changes their own password in the browser: Your profile, Your password, "Change it". It asks for the old password, and an owner for the six numbers from the phone. All other sign-ins end and this window stays open.
