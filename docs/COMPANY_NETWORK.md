# AMC in the network of a company

Many companies let requests out only through a proxy. AMC uses it for chats, for lists of models and for the test of a key.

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

The proxy wants a name and a password? Put them into the address: `http://name:password@proxy.example.org:8080`. AMC does not show or store them, and commands of an AI do not get them.

## What AMC refuses

Nothing goes around a proxy that is named. When AMC cannot use it, it sends nothing and says why:

- It does not reach the proxy, or the proxy wants a name and a password, or it does not let requests to this AI through.
- The proxy is of another kind (SOCKS). AMC takes addresses that begin with `http://` or `https://`.
- Node is too old. A proxy needs Node 22.21 or newer. The AMC app brings its own.

AMC checks every certificate. It ignores `NODE_TLS_REJECT_UNAUTHORIZED` in your shell and says so.

Helpers such as Claude Code or Codex get the proxy too, but never a password. When your proxy wants one, an owner names a proxy for the helper in `.amc/hosts.yaml`, under `env`.

## Not yet

Web pages that an AI opens, messages to services and time stamps still go out directly. A command that an AI runs in the fence does not use the proxy.
