# AFTER_FIRST_SCORE.md — What to do after your first AMC score

You ran `amc` and got a full score: in a terminal, by choosing "Score this folder" in the start menu (or with `amc --no-menu`); in a script or CI, `amc` prints it directly (in a folder AMC has not set up yet, `amc --yes`). This page explains the next moves without drowning you in every command AMC has.

---

## Step 1 — Understand the score

AMC scores trust maturity from **L0 to L5**.

High level:
- **L0 — Absent**: not evidenced
- **L1 — Initial**: self-declared (240 of the 244 questions cannot rise above L1 today)
- **L2 — Developing**: configuration evidence AMC observed (4 of the 244 questions can reach it today)
- **L3 — Defined**: native per-step tool evidence (AMC-5.29 only)
- **L4 — Managed**: verified anchored sampling (AMC-5.29 only)
- **L5 — Optimizing**: verified independent scoped attestation (AMC-5.29 only)

These are levels individual questions can reach, not the overall score. The score matters, but the score alone is not the point.

The point is:
- what gaps were found
- what evidence was observed
- what you should fix next

Read the two trust lines separately:

- **Artifact status** (`VALID`, `INVALID`, `UNSIGNED`) tells you whether the report and seal verify.
- **Evidence readiness** (`READY`, `LIMITED`, `INSUFFICIENT_EVIDENCE`, `UNVERIFIED`) tells you whether the evidence can support external claims.

A new folder may show `UNPINNED`. Compare the recorder fingerprint with a trusted copy from outside the folder.
A signature can pass while the report still says `INSUFFICIENT_EVIDENCE`.
Check what AMC observed and what someone reported before using a result.

---

## Step 2 — Inspect proof

Use the lifecycle evidence commands behind the score:

```bash
amc evidence lifecycle list
amc evidence episodes list
amc evidence decisions list
amc evidence observability list
```

These show the run artifact, evidence episode, recommendation receipts, component attribution, experience signals, and decision outcomes.

---

## Step 3 — Generate fixes

Use AMC to generate the next actions.

```bash
amc fix
```

Treat this as a starting point for implementation, not magic.

---

## Step 4 — Decide your next mode

After your first score, most users go into one of four modes.

### Mode A — Hardening

Focus on **Score**, **Shield**, and **Enforce**.

### Mode B — Observability

Focus on **Watch**, traces, anomalies, decision outcomes, and drift monitoring.

### Mode C — Governance / compliance

Focus on **Comply**, **Vault**, policy artifacts, and audit binders.

### Mode D — Scale

Focus on **Fleet**, score comparison, trust inventory, and portfolio reporting.

---

## Step 5 — Put it into CI if the score matters

If the score should affect releases, do not leave it as a one-off local ritual.

Start with:
- `.github/workflows/amc-score.yml`
- `docs/CI_TEMPLATES.md`

---

## Step 6 — Wrap your real agent if you have one

If you tested AMC on a toy path first, connect the real agent next.

- **Claude Code or Codex:** run `amc` and choose "Watch Claude Code as it works" or "Watch Codex as it works". AMC adds an observe-mode hook to the project and records each tool call the agent reports ([Sign in with Claude or ChatGPT](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md)).
- **Another runtime:** run it through an adapter.

```bash
amc adapters run --agent default --adapter <adapter> -- <your command>
```

That is how you move from exploratory scoring into execution evidence. Then score again: the score reflects only what AMC has recorded.

---

## Product Family

- **Score** — maturity score and gap analysis
- **Shield** — red-team and assurance packs
- **Enforce** — action governance and approvals
- **Vault** — signed records and evidence integrity checks
- **Watch** — traces, anomalies, monitoring, and decision observability
- **Comply** — framework mapping and audit reporting
- **Fleet** — multi-agent comparison and governance
- **Passport** — a self-issued, signed summary of an agent's results that others can check
