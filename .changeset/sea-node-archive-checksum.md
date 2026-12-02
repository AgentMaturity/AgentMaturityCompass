---
"agent-maturity-compass": patch
---

The experimental single-binary build (`npm run build:sea`) now checks a downloaded Node archive against the SHASUMS256.txt nodejs.org publishes and stops before extracting it when the digest differs. It also runs one exact postject version instead of whatever version is current.
