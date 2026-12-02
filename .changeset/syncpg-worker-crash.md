---
"agent-maturity-compass": patch
---

The Postgres session store no longer crashes the host process when its driver worker dies, and a reply it cannot pass back fails at once instead of after the full timeout. When a connection is lost or times out after a statement was sent, the error now says the outcome is unknown instead of claiming nothing was written. A worker that dies from an uncaught error or `process.exit()` is noticed at once, even by a caller that never yields: the next call fails without being sent, so a transaction does not carry on in autocommit. A worker that ends without running its handlers (out of memory) raises no flag: a call waiting on it, or a next call made before the event loop delivers the worker's `error` event, waits out the timeout and reports an unknown outcome; a caller that yields to the event loop between calls gets the immediate "not sent" failure instead.
