# AMC in the network of a company

Many companies let requests out only through a proxy. AMC uses it for chats, lists of models and the test of a key, for web pages that an AI opens, for web search, skills and add-ons from an address, messages to services, time stamps and sign-ins.

## Name the proxy in your shell

AMC takes the names that other programs take too, in large or small letters:

```bash
export HTTPS_PROXY=http://proxy.example.org:8080
export NO_PROXY=intranet.example.org      # addresses that AMC asks directly
amc up
```

- `HTTP_PROXY` and `ALL_PROXY` count when `HTTPS_PROXY` is not set.
- Programs on this computer, such as Ollama, are always asked directly. You do not need to list them.
- When AMC runs already, type `amc down` first. Node reads these names only when a program starts.
- `amc doctor` shows the proxy that counts, without its name and password.

## Or set it up in Settings

When you start AMC without a shell, for example with the AMC app: open **Settings**, **This computer**, **Company network**. Only an owner changes this, and only at the computer where AMC runs.

- Type the address of the proxy and the addresses that go without it, and choose the certificate file of your company.
- **Take it from this Mac** fills in the proxy of the computer. AMC does not load settings from a script at an address.
- **Try it** asks one AI company whether the way is open. It sends no key and no words, and saves nothing. It also says when somebody opens the traffic on the way.
- The certificate counts at once. The proxy counts after you close AMC and open it again.
- In Pro stands a list with the addresses and ports that this workspace needs, for the people who look after your network. What answers on this computer is not on it.

AMC keeps this in the signed file `.amc/studio/network.yaml`. A signed row in the evidence says who changed it. A name in the shell counts first. Commands in a terminal take only the names of the shell.

## A proxy with a password

The proxy wants a name and a password? Put them into the address: `http://name:password@proxy.example.org:8080`. AMC does not show or store them, and commands of an AI do not get them. Settings does not take them.

## The certificate of your company

Some companies open encrypted traffic to look at it. Requests then show a certificate of the company.

- AMC trusts what this computer trusts, as a browser does. Where your company set up the computer, there is nothing to do.
- Otherwise ask for the certificate file. Choose it in Settings, or name it in the shell: `export NODE_EXTRA_CA_CERTS=/path/to/company.pem`.
- With Node older than 22.19, only the named file counts.

Whoever runs such a certificate may be able to read what goes out. To see whether somebody does, open an AI in Connections with Pro switched on and press **Look who opens the traffic**.

When a certificate is unknown, has ended or belongs to another address, AMC does not connect. Nothing is sent. You cannot accept it with a click.

## What AMC refuses

Nothing goes around a proxy that is named, in any part of AMC. When AMC cannot use it, it sends nothing and says why:

- It does not reach the proxy, or the proxy wants a name and a password, or it does not let requests to this AI through.
- The proxy is of another kind (SOCKS). AMC takes addresses that begin with `http://` or `https://`.
- Node is too old. A proxy needs Node 22.21 or newer. The AMC app brings its own.

AMC checks every certificate. It ignores `NODE_TLS_REJECT_UNAUTHORIZED` in your shell and says so.

Helpers such as Claude Code or Codex get the proxy too, but never a password. When your proxy wants one, an owner names a proxy for the helper in `.amc/hosts.yaml`, under `env`.

## Who looks up an address

Before an AI opens a page, AMC checks two things: is the address on your list of allowed sites, and does it lead out of your network. Behind a proxy this works like this:

- A site that is not on your list never reaches the proxy.
- When this computer can look up the address, AMC checks where it leads, as it does without a proxy.
- Behind many proxies only the proxy can look up an address. Then the request goes out by its name, and the record says: "The proxy looked up this address. AMC did not check it."
- Names that can only be inside your network, such as `intranet`, `printer.local` or `db.internal`, are refused: "AMC does not open addresses inside your network for an AI." The proxy never hears of them.

Without a proxy nothing changes. An address that nobody can look up is refused.

## Commands of an AI

A command that an AI runs in the fence, such as `npm`, `git` or `pip`, reaches only the sites that you allowed. AMC checks the site first and then goes through the proxy of your company. The command never sees the address of that proxy, its name or its password.

- A site that you did not allow never reaches the proxy.
- When the proxy says no, the command gets this sentence: "The proxy of your company does not let this command reach registry.npmjs.org."
- When you named a certificate file, `npm`, `git`, `pip` and programs in Node and Python trust it in the fence too, beside the usual ones. On a Mac, the `curl` of Apple and programs written in Go do not read such a file.
- A tool program that you start with `npx` does not go this way. Give it what it needs where you set it up.
