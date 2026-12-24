---
"agent-maturity-compass": minor
---

AMC works behind the proxy of a company. It takes `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY` from your shell for chats, lists of models and the test of a key. Programs on this computer are always asked directly. When the proxy cannot be used, AMC sends nothing and says why: the proxy is away, it wants a name and a password, or it does not let requests to this AI through. `amc doctor` names the proxy that counts. AMC ignores `NODE_TLS_REJECT_UNAUTHORIZED`, so every certificate is checked. `docs/COMPANY_NETWORK.md` explains it.

Where a company opens encrypted traffic, AMC trusts the certificates that the computer trusts, as a browser does, and the file that `NODE_EXTRA_CA_CERTS` names. The usual public certificates go on counting beside them, also for messages to services. An unknown, ended or wrong certificate gets a sentence that says what to do.

Settings, This computer, has "Company network" for people who start AMC without a shell. An owner types the proxy, chooses the certificate file, presses "Try it" and reads what works. The settings are signed. Connections can say who opens the traffic to an AI company on its way.
