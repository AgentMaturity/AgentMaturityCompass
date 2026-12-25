# BENCH REGISTRY

Bench registries are deterministic, signed indexes of `.amcbench` artifacts that work with file paths, LAN HTTP, or static hosting.

## Registry Layout

```text
registry/
  index.json
  index.sig
  registry.pub
  benches/<benchId>/<version>/bench.amcbench
  benches/<benchId>/<version>/bench.amcbench.sha256
```

## Create + Publish

```bash
amc bench registry init --dir ./bench-registry --id official --name "Official Registry"
amc bench registry publish \
  --dir ./bench-registry \
  --file .amc/bench/exports/workspace/workspace/latest.amcbench \
  --registry-key <private key path printed by init>
amc bench registry verify --dir ./bench-registry --pubkey <recorded-registry.pub>
```

`bench registry verify` admits the index signer only when `--pubkey` or a signed trust list pins it for `artifact-seal`; the `registry.pub` in the directory never vouches for itself. Pin the copy you recorded at `init`. Without a pin it exits 1; `--allow-unpinned` gives an integrity-only exit 2 with `UNTRUSTED:` on stderr.

Serve locally/LAN:

```bash
amc bench registry serve --dir ./bench-registry --host 127.0.0.1 --port 9988
```

`init` writes the registry's private key outside the registry directory: by default `<AMC home>/registry-keys/bench-registry-<fingerprint>.key` (mode 0600), or the file you name with `--key-out`, and prints it as `Private key:`. `serve` answers only for `index.json` (also at `/`), `index.sig`, `registry.pub` and the artifact files under `benches/`; every other path is 404. A registry made by an earlier build still holds `registry.key` in its directory: `serve` moves that file to the default key location before it listens and prints a warning. If such a registry was ever served to another machine, or its directory was ever copied, uploaded or committed with `registry.key` in it (a static host, a shared folder, a repository), treat the key as exposed: delete `registry.key` from every such copy and run `amc bench registry rotate-key --dir ./bench-registry --registry-key <current key>`, which moves a key that is still in the directory out, writes a new key, re-signs the index with it and prints the new fingerprint; every client must then pin the new fingerprint again, out of band, and remove the old fingerprint from its pins and trust lists.

`init` makes a new registry only: in a folder that already holds one it stops and changes nothing. `publish` adds to the list and `rotate-key` signs it again only while `index.sig` verifies under `registry.pub`, so a list that was edited by hand is refused. `init`, `publish` and `rotate-key` work on a registry one after another: a command that waits longer than five seconds stops and says that the registry is busy. An entry of the list names a file inside the registry; `verify` and the clients refuse any other path.

`publish` does not move a key that is still in the directory. Before you copy the directory anywhere, check that it holds no `registry.key`: `serve` and `rotate-key` move the file out and print where it went, and you can also move it yourself to a private place and pass its new path as `--registry-key`.

`rotate-key` replaces `registry.pub`, `index.json` and `index.sig` one after another, and it cannot be run again on a directory where it stopped between them. Copy those three files before you rotate. If it is interrupted, put the copies back and run it again: if the current key was in the directory, the first run moved it and printed its new path, and if you named a `--key-out` file, name another, because the first run already wrote that one. A key change that is refused writes nothing and leaves no new key file. `rotate-key` does not delete the old key file; that key no longer matches `registry.pub`.

The server does not follow symbolic links: a file or folder under the registry directory that is a symbolic link answers 404.

## Workspace Trust Model

Workspace imports are constrained by signed registry allowlists in:

- `.amc/bench/imports/registries.yaml`
- `.amc/bench/imports/registries.yaml.sig`

Each allowlist entry pins:

- registry fingerprint
- allowed bench signer fingerprints
- trust-label policy
- proof requirements

Import fails closed when any signature, digest, fingerprint, or policy gate fails.

## Import + Browse

```bash
amc bench registries
amc bench search --registry ./bench-registry --query workspace
amc bench import --registry-id official --bench <benchId>@latest
amc bench list-imports
```
