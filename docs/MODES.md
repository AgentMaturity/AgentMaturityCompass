# MODES

AMC supports two CLI roles:
- `owner` (default)
- `agent`

Mode file:
- `.amc/mode.json`

## Switch Mode

```bash
amc mode owner
amc mode agent
amc mode
```

Leaving agent mode needs owner proof: `amc mode owner` prompts for the vault passphrase (it does not read `AMC_VAULT_PASSPHRASE`) and refuses a wrong passphrase or a workspace with no vault.

The mode fails closed. A missing `.amc/mode.json` is owner (a workspace that never entered agent mode); a file that exists but cannot be read, does not parse or names no known mode is agent. The file is not signed: because a missing file must read as owner for fresh workspaces, anyone able to forge it could delete it instead, so keeping `.amc` out of the agent's write reach is the confinement layer's job.

## Owner Mode

Can modify signed posture and governance:
- set targets
- rotate vault keys
- apply archetypes/tuning/upgrades
- sign artifacts (bundles/certs/configs), such as `amc tools sign`, `amc budgets sign` and `amc ops sign`
- create and sign the first settings of a part of AMC, such as `amc compliance init` and `amc integrations init`
- name the owner or the environment of an agent (`amc fleet tag`)
- say who may do what: accounts and roles (`amc user add`, `amc host membership grant`), and which device or program connects (`amc pair create`, `amc connect hooks install`)
- bring in or take out a pack or an extension (`amc marketplace install`, `amc native-extension install`), and put resources into force (`amc resource apply`)

## Agent Mode

Read-only/self-check focused. Owner-only commands are blocked (for example `target set`, `vault rotate-keys`, `bundle export`, `certify`, `fix-signatures`).

Agent mode can still run evidence collection + diagnostics:
- `amc run`
- `amc agent diagnose` (the run is saved; a plan stays with the owner)
- `amc report`
- `amc history`
- `amc compare`
- `amc learn`
