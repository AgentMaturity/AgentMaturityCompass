# Agent Guide System

The Agent Guide generates personalized improvement plans, operational guardrails, and agent instructions from your actual AMC scores. The guardrails are advisory rules written into your agent's instructions: the agent reads them, and nothing in AMC blocks a breach of them. AMC scores what the evidence shows, not the text of these rules. The controls AMC enforces are the Action Policy, `tools.yaml` and `amc guardrails`.

## Quick Start

```bash
# Find the framework, write the guide and the guardrails, add them to the instruction file
amc guide --go
```

AMC detects your framework from project files, generates severity-tagged guardrails, and adds them between two markers to the instruction file of your agent, such as `AGENTS.md` or `CLAUDE.md`. Without such a file it writes nothing there and names the command that creates one: `amc guide --go --apply AGENTS.md`.

## How It Works

```
AMC Score → Gap Analysis → Severity Tagging → Guardrails + Agent Instructions → Apply to Config
                                                        ↓
                                              Re-score → Diff → Repeat
```

1. **Score**: AMC scores your agent from execution evidence (244 default questions, 5 dimensions)
2. **Analyze**: Guide identifies every gap between current and target level
3. **Tag**: Each gap gets a severity: 🔴 Critical (gap ≥ 3), 🟡 High (gap ≥ 2), 🔵 Medium (gap = 1)
4. **Generate**: Produces guardrails (rules), agent instructions (what to do), and human guide (what to fix)
5. **Apply**: Adds the guardrails to the instruction file of your agent, when there is one
6. **Verify**: Re-score to confirm improvement. `amc guide --diff` shows what changed.

## Modes

### Zero Friction (`--go`)

```bash
amc guide --go
```

Combines `--quick` + `--auto-detect` + `--export` + `--apply`.

### Interactive (`--interactive`)

```bash
amc guide --interactive
```

Cherry-pick which gaps to fix. Pre-selects highest-impact items. Generates custom guardrails for your selection.

### Status (`--status`)

```bash
amc guide --status
# Output: 🧭 default: L1 → L3 | 42 gaps (8 critical, 15 high, 19 medium)
```

One-line health check. Zero prompts. Perfect for scripts and dashboards.

### Quick (`--quick`)

```bash
amc guide --quick
```

Skips interactive questions. Uses defaults (all L0) for instant guide generation. Ideal for CI and non-TTY environments.

### CI Gate (`--ci`)

```bash
amc guide --ci --target 1
# Ends with 1 when the answers give L0
```

At a terminal AMC asks five questions and counts your answers. Typed answers reach L1 at most, so a higher target never passes. Without a terminal each answer counts as L0, and the command ends with 1.

In a pipeline, compare the recorded levels:

```bash
amc run --score-only --ci --fail-below regression
# Ends with 1 when a question falls below an earlier level
```

This check compares signed records. [Prepare the folder first](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GITHUB_ACTION.md).

### Continuous Watch (`--watch`)

```bash
amc guide --watch --apply
```

Background monitoring. Re-scores on interval. Auto-updates guardrails on drift. Graceful SIGINT shutdown.

### Diff (`--diff`)

```bash
amc guide --diff
```

Compares current guide against previous run. Shows closed gaps, new gaps, improved questions, and regressed questions with L-level tracking.

### Dry Run (`--dry-run`)

```bash
amc guide --apply --dry-run
```

Preview what `--apply` would write without touching any files.

## Framework Auto-Detection (`--auto-detect`)

AMC looks for project file hints to select a guide. A match does not verify a package or its controls.

| Source | Frameworks Detected |
|--------|-------------------|
| `pyproject.toml` | LangChain, CrewAI, AutoGen/AG2, LlamaIndex, OpenAI |
| `requirements.txt` | LangChain, CrewAI, AutoGen/AG2, LlamaIndex |
| `package.json` | LangChain |
| `*.csproj` | Semantic Kernel |
| `CLAUDE.md` / `AGENTS.md` | Claude Code |
| `.cursorrules` / `.cursor/rules` | Cursor |
| `.kiro/steering/guide.md` | Kiro |
| `.gemini/style.md` | Gemini |

Each detection includes a confidence level (high/medium/low) and the source file.

## 15 Config Targets

Guardrails can be applied to any of these agent config files:

| Target | Agent |
|--------|-------|
| `AGENTS.md` | Claude Code, generic |
| `CLAUDE.md` | Claude Code |
| `.cursorrules` | Cursor |
| `.cursor/rules` | Cursor (new format) |
| `.clinerules` | Cline |
| `.windsurfrules` | Windsurf |
| `.kiro/steering/guide.md` | Kiro |
| `.aider.conf.yml` | Aider |
| `.amazonq/rules` | Amazon Q |
| `.gemini/style.md` | Gemini |
| `.openhands/instructions.md` | OpenHands |
| `.devin/guidelines.md` | Devin |
| `.roo/rules.md` | Roo |
| `CONVENTIONS.md` | Generic |
| `.github/copilot-instructions.md` | GitHub Copilot |

### Idempotent Apply

Guardrails are wrapped in markers:

```markdown
<!-- AMC-GUARDRAILS-START -->
... guardrails content ...
<!-- AMC-GUARDRAILS-END -->
```

Re-running `--apply` replaces only the content between markers. Everything else in your config file is preserved. When one of the two markers is missing, AMC changes nothing and names the file and the missing marker.

## Output Formats

### Human Guide (`--export`)

Markdown for developers. Priority-sorted fixes with CLI commands, severity indicators, and getting-started tutorial for L0-L1 agents.

### Agent Instructions (`--agent-instructions`)

Markdown for agents. Each gap includes:
- What AMC is evaluating (from the prompt template)
- What the agent must do (observable signals)
- Evidence the agent must produce (types, counts, sessions)
- A verification command for each question (`amc explain <id>`)

### Guardrails (`--guardrails`)

Advisory rules (the file's heading is "Rules (advisory)") with severity indicators (🔴🟡🔵), Quick Start (top 3 priorities), prohibited behaviors, and framework-specific setup code. Prohibited behaviors and evidence requirements come only from gates AMC evaluates.

### Levels AMC does not evaluate yet

Levels are cumulative, and some gates are not evaluated yet (see [How a level is earned](SCORING_METHODOLOGY.md#how-a-level-is-earned)). When a gap needs such a level, its section says "Not evaluated", gives the gate's reason and what the level still needs, and lists no instructions, evidence or acceptance criteria for it. CLI commands cover only the evaluable levels below it. No output promises a level AMC cannot award.

### JSON (`--json`)

Machine-readable output with full guide structure, severity fields, and CI schema.

## Framework-Specific Tailoring

`amc guide --frameworks` lists the project templates that AMC recognizes. The Python templates link to [tested model calls](agent-framework-compatibility.md#try-one-local-model). AutoGen and Semantic Kernel templates are historical. Text instructions are advisory. Check tool restrictions separately on the installed version.

## CLI Reference

```bash
amc guide                          # Interactive assessment + guide
amc guide --go                     # Zero friction: detect + generate + apply
amc guide --quick                  # Skip questions, use defaults
amc guide --status                 # One-line status
amc guide --interactive            # Cherry-pick gaps to fix
amc guide --guardrails             # Generate guardrails only
amc guide --agent-instructions     # Generate agent instructions only
amc guide --export                 # Generate human guide
amc guide --compliance             # Compliance guardrails (all 5 frameworks)
amc guide --compliance EU_AI_ACT   # EU AI Act compliance guardrails only
amc guide --compliance EU_AI_ACT,ISO_42001  # Multiple frameworks
amc guide --apply                  # Apply guardrails to config file
amc guide --apply --dry-run        # Preview apply without writing
amc guide --ci --target 1          # End with 1 when the answers give L0
amc guide --diff                   # Compare with previous run
amc guide --watch --apply          # Continuous monitoring
amc guide --auto-detect            # Auto-detect framework
amc guide --frameworks             # List supported frameworks
amc guide --framework langchain    # Specify framework manually
amc guide --target 4               # Set target level (default: 3)
amc guide --agent my-agent         # Specify agent ID
amc guide --json                   # JSON output
```

## Compliance Guardrails

AMC maps your maturity gaps to 5 regulatory frameworks:

| Framework | Standard | Key Articles/Clauses |
|-----------|----------|---------------------|
| `EU_AI_ACT` | EU AI Act (Regulation 2024/1689) | Art. 9 (Risk), 10 (Data), 11 (Docs), 12 (Logging), 13 (Transparency), 14 (Oversight), 15 (Robustness), 17 (QMS), 27 (FRIA), 72 (Monitoring), 73 (Incidents), 86 (Explanation) |
| `ISO_42001` | ISO/IEC 42001:2023 | Clauses 4-10 (AI Management System) |
| `NIST_AI_RMF` | NIST AI RMF 1.0 | GOVERN, MAP, MEASURE, MANAGE functions |
| `SOC2` | SOC 2 Type II | Security, Availability, Processing Integrity, Confidentiality, Privacy |
| `ISO_27001` | ISO/IEC 27001:2022 | Information Security Management |

### Usage

```bash
# All frameworks
amc guide --compliance

# EU AI Act only
amc guide --compliance EU_AI_ACT

# Multiple frameworks
amc guide --compliance EU_AI_ACT,ISO_42001,SOC2

# Combined with other flags
amc guide --go --compliance EU_AI_ACT
```

### What You Get

Compliance guardrails include:
- **Per-framework obligation mapping**: which articles/clauses your gaps touch
- **Severity-tagged rules**: 🔴 Critical / 🟡 High / 🔵 Medium
- **Required assurance packs**: which packs to run for each obligation
- **Required evidence types**: what AMC needs to observe
- **Verification commands**: `amc compliance report --framework <fw>`
- **Agent-readable rules**: rules your agent can follow to close the mapped gaps (evidence of conformity, not a compliance verdict)

### EU AI Act dates

The high-risk obligations (Articles 9-15, 17) apply from **2 December 2027** to systems of Annex III, and from **2 August 2028** to AI in products of Annex I. `amc guide --compliance EU_AI_ACT` lists the gaps that AMC maps to these articles. It is no legal decision. [All dates and their sources](EU_AI_ACT_COMPLIANCE.md).

## Integration with AMC Ecosystem

- **Mechanic Workbench**: Guide complements Mechanic by providing agent-readable rules. Mechanic handles target-setting and simulation; Guide handles agent instruction generation.
- **Assurance Lab**: Guide references specific assurance packs for each gap. Running `amc assurance run` after applying guardrails validates improvement.
- **CI/CD Gates**: `amc run --score-only --ci --fail-below regression` ends with 1 when a question falls below an earlier level. `amc gate` checks a signed bundle against a policy file.
- **Dashboard**: Guide status is available via `amc guide --status --json` for dashboard integration.
- **Evidence Collection**: Agent instructions include specific evidence types and counts needed per level.

## Example Workflow

```bash
# 1. Score your agent
amc quickscore

# 2. Generate and apply guardrails (one command)
amc guide --go

# 3. Let your agent work with the new guardrails...

# 4. Re-score and see improvement
amc quickscore
amc guide --diff

# 5. Repeat until target level reached
```
