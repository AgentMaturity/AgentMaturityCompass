# ENTERPRISE.md — AMC Enterprise

## What Enterprise adds

The whole AMC product, the trust stack and all 41 Industry Packs, is free and MIT licensed (Industry Packs in the current source build; the published 1.1.1 release still asks for a licence for them). Enterprise is a contact-first plan, not a self-serve product, and adds services only:

1. **Priority support** — faster response times and dedicated channels
2. **Custom pack development** — bespoke domain packs for your specific regulatory or industry needs
3. **Deployment assistance** — help with self-hosted, on-prem, or hybrid deployments

## What is already free

Everything else:
- Score, Shield, Enforce, Vault, Watch, Comply, Fleet, Passport
- All <!-- amc:count:adapters -->16<!-- /amc:count --> framework adapters
- 1,342 CLI command paths
- 244 default diagnostic questions plus the free, opt-in 20-question lifecycle expansion
- <!-- amc:count:assurancePacksRegistered -->148<!-- /amc:count --> registered adversarial assurance packs
- All 41 Industry Packs
- Browser playground
- CI trust gates
- GitHub Action

## Industry Packs are free

All 41 domain-specific packs are free for everyone in the current source build (unreleased; the source reports version 1.2.0), with no licence, account or payment; they are not an Enterprise feature. The published 1.1.1 release still asks for a licence before pack questions and runs, and its checkout never went live. They span seven stations: Health, Wealth, Education, Mobility, Technology, Environment and Governance ([DOMAIN_PACKS.md](DOMAIN_PACKS.md) gives the counts per station; `amc domain pack list` lists every pack). Each is a self-reported questionnaire whose content is experimental, never a certification or a compliance verdict.

## Deployment options

| Option | Best for |
|---|---|
| Self-hosted | Teams that need full internal control |
| Managed/hosted | Teams that want reduced operational overhead |
| On-premises | Regulated environments with data residency requirements |
| Hybrid | Cloud scoring + on-prem evidence storage |

All deployment options use the same AMC trust stack. No feature differences by deployment type.

### Organisation floor on managed machines

An administrator can set limits that every workspace on a machine must stay inside: tools, action classes, approval
classes, models and provider addresses, the shell's network and the unconfined-shell opt-in, signed evidence and folder
consent. The floor is one signed file installed by MDM or configuration management (Jamf, Kandji, Intune, Ansible,
Puppet, a base image) in a root-owned system folder; AMC runs no server for it. Write and sign it with
`amc managed sign`, check it with `amc managed verify` before publishing, and see it on a machine with
`amc managed show`. Format, install lines, rotation and limits: [MANAGED_POLICY.md](MANAGED_POLICY.md).

## How to engage

1. Start with the free open-source tier — it includes the full trust stack
2. Evaluate whether your industry needs sector-specific diagnostics
3. If yes, run the free Industry Packs; contact us about Enterprise only for priority support, custom pack development or deployment assistance
4. See `docs/PRICING.md` and `docs/PRODUCT_EDITIONS.md` for the full matrix

## Read next
- `docs/MANAGED_POLICY.md`
- `docs/PRICING.md`
- `docs/PRODUCT_EDITIONS.md`
- `docs/DEPLOYMENT_OPTIONS.md`
- `docs/SERVICES_AND_SUPPORT.md`
