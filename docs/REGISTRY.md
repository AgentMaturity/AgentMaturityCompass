# Plugin Registry

AMC registries are deterministic, signed indexes for `.amcplug` packages.

## Registry Layout

```text
registry/
  index.json
  index.sig
  registry.pub
  packages/<pluginId>/<version>/plugin.amcplug
  packages/<pluginId>/<version>/plugin.amcplug.sha256
```

- `index.sig` is signed with the registry's private key, which `init` writes outside the registry directory: by default `<AMC home>/registry-keys/plugin-registry-<fingerprint>.key` (mode 0600), or the file you name with `--key-out`. `init` prints the path as `key:`.
- Consumers pin `registry.pub` fingerprint in signed workspace config.

## Create and Publish

```bash
amc plugin registry init --dir ./registry --registry-id official --registry-name "Official Registry"
amc plugin registry publish --dir ./registry --file ./dist/my.amcplug --registry-key <key path printed by init>
amc plugin registry verify --dir ./registry --pubkey <recorded-registry.pub>
```

Serve locally (LAN/offline):

```bash
amc plugin registry serve --dir ./registry --host 127.0.0.1 --port 9876
```

`serve` answers only for `index.json` (also at `/`), `index.sig`, `registry.pub` and the package files under `packages/`; every other path is 404. A registry made by an earlier build still holds `registry.key` in its directory: `serve` moves that file to the default key location before it listens and prints a warning. If such a registry was ever served to another machine, or its directory was ever copied, uploaded or committed with `registry.key` in it (a static host, a shared folder, a repository), treat the key as exposed: delete `registry.key` from every such copy and run `amc plugin registry rotate-key --dir ./registry --registry-key <current key>`, which moves a key that is still in the directory out, writes a new key, re-signs the index with it and prints the new fingerprint; every client must then pin the new fingerprint again, out of band, and remove the old fingerprint from its pins and trust lists.

`init` makes a new registry only: in a folder that already holds one it stops and changes nothing. `publish` adds to the list and `rotate-key` signs it again only while `index.sig` verifies under `registry.pub`, so a list that was edited by hand is refused. `init`, `publish` and `rotate-key` work on a registry one after another: a command that waits longer than five seconds stops and says that the registry is busy. An entry of the list names a file inside the registry; `verify` and the clients refuse any other path.

`publish` does not move a key that is still in the directory. Before you copy the directory anywhere, check that it holds no `registry.key`: `serve` and `rotate-key` move the file out and print where it went, and you can also move it yourself to a private place and pass its new path as `--registry-key`.

`rotate-key` replaces `registry.pub`, `index.json` and `index.sig` one after another, and it cannot be run again on a directory where it stopped between them. Copy those three files before you rotate. If it is interrupted, put the copies back and run it again: if the current key was in the directory, the first run moved it and printed its new path, and if you named a `--key-out` file, name another, because the first run already wrote that one. A key change that is refused writes nothing and leaves no new key file. `rotate-key` does not delete the old key file; that key no longer matches `registry.pub`.

The server does not follow symbolic links: a file or folder under the registry directory that is a symbolic link answers 404.

## Workspace Trust Configuration

Configured in signed `.amc/plugins/registries.yaml`:

- pinned registry fingerprint
- allowed publisher fingerprints
- allowed risk categories

Apply config:

```bash
amc plugin registries-apply --file ./registries.yaml
```

## Search and Install

```bash
amc plugin search --registry http://127.0.0.1:9876 --query "policy"
amc plugin install --registry official amc.plugin.example@1.0.0
```

Install is not immediate; it creates an approval request that must pass quorum before `amc plugin execute`.
