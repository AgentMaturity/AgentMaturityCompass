---
"agent-maturity-compass": patch
---

AMC service worker: the precache list now carries the console's shared shell, the sign-in card and the updated modules (`focusableScroll.js`, `industryPackView.js`, `ops.js`, `components/claimBadge.js`), every precached path is checked to exist (one wrong path stops the service worker from installing), and the cache name moves to `amc-console-v13` so upgraded consoles drop the old entries. Assets are still fetched network-first; this is not an offline mode.
