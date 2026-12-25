---
"agent-maturity-compass": minor
---

AMC works behind the proxy of a company. It takes `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY` from your shell for chats, lists of models and the test of a key. Programs on this computer are always asked directly. When the proxy cannot be used, AMC sends nothing and says why: the proxy is away, it wants a name and a password, or it does not let requests to this AI through. `amc doctor` names the proxy that counts. AMC ignores `NODE_TLS_REJECT_UNAUTHORIZED`, so every certificate is checked. `docs/COMPANY_NETWORK.md` explains it.

Web pages, web search, messages to services, time stamps, sign-ins at a company and the gateway go through the proxy too. The list of allowed sites counts first. When only the proxy can look up an address, the record says so. Names inside your network are refused before the proxy hears of them.

Commands of an AI in the fence, such as `npm`, `git` and `pip`, reach the sites that you allowed through the proxy too, and trust the certificate file of your company. They never see the address or the password of the proxy.

Where a company opens encrypted traffic, AMC trusts the certificates that the computer trusts, as a browser does, and the file that `NODE_EXTRA_CA_CERTS` names. The usual public certificates go on counting beside them, also for messages to services. An unknown, ended or wrong certificate gets a sentence that says what to do.

Settings, This computer, has "Company network" for people who start AMC without a shell. An owner types the proxy, chooses the certificate file, presses "Try it" and reads what works. The settings are signed. Connections can say who opens the traffic to an AI company on its way.

"Lock AMC" in the menu locks every window of the browser until you type your password, and your AIs go on working. "Lock after" in the settings does it by itself after 5 minutes, 15 minutes or 1 hour. "Stay signed in" makes your sign-in shorter, and an owner sets the most hours for everybody in People: 1 hour, 8 hours or 1 day.

Everybody can protect their sign-in with six numbers from a phone app: "Add a second step" on the profile. An owner can ask it of everybody in People, and can take it off for somebody who lost the phone and the recovery codes. Every sign-in of that person ends with it.

An account can have a last day, and then it ends by itself. While somebody is away, an owner lets another person answer until a day: that person says yes under their own name and never for their own question. Both stand in People under "More", and in the terminal as `amc user add … --until 2027-01-08` and `amc user lend`. New roles end what was lent. After a change of the role, the page for signing in opens at once again.
freeze-exception: SH-UI - `amc user lend` lets somebody answer until a day while another person is away.

On a shared server the page for signing in has a button for each company, "Sign in with …", and shows no fields for a name and a password where the administrator switched them off. When a company refuses somebody, the page says so and whom to ask.

"Change how you are shown" on the profile sets the name AMC greets you with, one or two letters and a colour. Only you see them. An owner can correct a mistake in somebody's name for signatures in People under "More", with the six numbers from their phone. Signatures that are there already keep the old name.

A sign-in at a tool service, for example Notion or Linear, also works where only the proxy can look up its address.
