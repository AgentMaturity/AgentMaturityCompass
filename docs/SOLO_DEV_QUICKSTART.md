# Solo Developer Quickstart

> **First time here?** [Start with one recorded action](START_HERE.md#first-recorded-action). Follow that page for setup and verification. The sections below are reference material.

If you are one person trying to evaluate or harden an agent quickly, start here.

## Goal

Get from zero to first score with the least possible ceremony.

## Fast path

```bash
curl -fsSL https://agentmaturity.co/install.sh | sh && amc
```

Or install AMC globally:

```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
amc init
amc doctor
amc
```

## Best next docs

1. `docs/QUICKSTART.md`
2. `docs/COMPATIBILITY_MATRIX.md`
3. `docs/STARTER_BLUEPRINTS.md`
4. `docs/TROUBLESHOOTING.md`

## Best next commands

```bash
amc fix
amc observe timeline
amc trace list
amc assurance run --all
```

## When to stop overthinking it

If you just want to know whether your agent is reckless, run full score, then inspect the caps and fixes. You do not need to ingest the whole governance universe on day one.
