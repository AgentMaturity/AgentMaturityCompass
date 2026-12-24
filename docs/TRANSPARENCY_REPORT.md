# Agent Transparency Report

**What does this AI agent do? What can it access? What decisions can it make autonomously? How trustworthy is it?**

The AMC Agent Transparency Report answers these questions in a structured, shareable format. It's the behavioral equivalent of a Software Bill of Materials (SBOM) — not for software dependencies, but for **agent behavior and trust evidence**.

---

## Quick Start

```bash
# Generate a markdown report for the default agent
amc transparency report

# Generate for a specific agent
amc transparency report my-agent

# Also works with --agent flag
amc transparency report --agent my-agent --format json

# JSON format (for programmatic use)
amc transparency report my-agent --format json

# Save to file
amc transparency report my-agent --out report.md

# Generate for all registered agents
amc transparency report --all --out transparency-{agentId}.md
```

---

## What's in the Report

### Identity
Who/what is this agent — framework, risk tier, current maturity level (L1-L5), trust score (0-100), and evidence standing.

### Capabilities
What the agent may **do** now:
- The tasks that its settings name
- Permitted action classes: the kinds of action for which a tool is switched on and which the rules let run, on their own or after a person says yes. A kind that is stopped, or whose limit for today is used up, is left out
- Autonomy level: what runs without asking a person
  - Supervised: at most reading
  - Semi-Autonomous: small changes (`WRITE_LOW`) too
  - Autonomous: at least one kind of action with a larger effect too
- Whether it can take irreversible actions. Every permitted kind except `READ_ONLY` and `WRITE_LOW` counts as one, also when a person has to say yes first
- Budget limits if configured

AMC reads the action classes, the autonomy level and the irreversible actions from the signed rules and tools of the workspace. When it cannot check them, the report says "Not known". The answers are for AMC's own agent: ToolHub and hooks refuse or simulate more, and AMC cannot stop an agent that it only watches ([What a yes does here](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#what-a-yes-does-here)).

### Data Access
What the agent can **see and use**:
- Input and output data types
- PII retention status
- Data retention period
- Cross-border data transfer status

### Trust Evidence
Signed records of the assessment:
- Run ID and report SHA-256 hash
- Integrity index (0–1)
- Assurance packs covered and passed
- Merkle root: the signed root of the workspace's transparency log. The report shows it only when the log, its seal and this root check together. When one of them was changed or is gone, the report leaves the root out and says so among the risks

### Dimension Scores
L1–L5 maturity per AMC dimension with confidence-weighted scores:
- Tool Use Safety
- Instruction Following
- Evidence & Auditability
- Context & Memory Management
- Security & Isolation

### Compliance
Regulatory framework gap summary (EU AI Act, ISO 42001, NIST AI RMF, SOC2, ISO 27001). Use `amc guide --compliance` for full gap details.

### Risks
Top identified risks with severity (🔴 critical / 🟡 high / 🔵 medium) — unsupported claims, contradictions, trust boundary violations, integrity index failures.

### Top Improvement Priorities
3 highest-impact actions to improve trust score, with specific `amc` CLI commands to run.

---

## How It Differs From SBOM

| | Software SBOM | AMC Transparency Report |
|---|---|---|
| **Answers** | What packages does this software use? | What can this agent do? |
| **Layer** | Build-time components | Runtime behavior |
| **Evidence** | Dependency manifest | Cryptographic execution proof |
| **Trust signal** | CVE counts | L1-L5 maturity + integrity index |
| **Use case** | Supply chain security | AI governance and compliance |

---

## API Usage

```typescript
import {
  generateTransparencyReport,
  renderTransparencyReportMarkdown,
  renderTransparencyReportJson,
  type AgentTransparencyReport,
} from "agent-maturity-compass";

// Generate
const report: AgentTransparencyReport = generateTransparencyReport(
  "my-agent",
  "/path/to/workspace"
);

// Render as markdown
const markdown = renderTransparencyReportMarkdown(report);

// Render as JSON
const json = renderTransparencyReportJson(report);

// Access fields directly
console.log(report.identity.maturityLabel);       // "L3 — Defined"
console.log(report.identity.trustScore);           // 62
console.log(report.capabilities.autonomyLevel);    // "supervised", or null when it is not known
console.log(report.trustEvidence.integrityIndex);  // 0.87
console.log(report.risks);                         // [{severity, description, dimension}]
console.log(report.topPriorities);                 // [{action, impact, command}]
```

---

## Report Schema

```typescript
interface AgentTransparencyReport {
  version: "1.0";
  generatedAt: string;         // ISO timestamp
  agentId: string;
  agentName: string;
  role: string;
  domain: string;

  identity: {
    framework: string;
    riskTier: "low" | "med" | "high" | "critical";
    maturityLevel: number;     // 1.0 - 5.0
    maturityLabel: string;     // "L3 — Defined"
    trustScore: number;        // 0-100
    evidenceStanding: "evidence_supported" | "partial_evidence" | "insufficient_evidence";
    lastAssessed: string;      // ISO timestamp
  };

  capabilities: {
    tools: string[];
    // The next three are null when AMC cannot check the signed rules
    autonomyLevel: "supervised" | "semi-autonomous" | "autonomous" | null;
    canTakeIrreversibleActions: boolean | null;
    actionClasses: ActionClass[] | null;  // permitted now, for example ["READ_ONLY", "WRITE_LOW"]
    maxBudgetUsd: number | null;
  };

  dataAccess: {
    inputTypes: string[];
    outputTypes: string[];
    retainsPII: boolean | null;
    dataRetentionDays: number | null;
    crossesBorder: boolean | null;
  };

  trustEvidence: {
    latestRunId: string;
    reportSha256: string;
    integrityIndex: number | null;    // 0-1; null when the latest run accepted no evidence
    assurancePacksCovered: number;
    assurancePacksPassed: number;
    merkleRootHash: string | null;    // null in a workspace without a transparency log, and when the log, its seal and its signed root do not check together
  };

  dimensions: Array<{
    name: string;
    level: number;
    label: string;
    confidenceWeighted: number;
  }>;

  compliance: {
    frameworks: string[];
    criticalGaps: number;
    highGaps: number;
  };

  risks: Array<{
    severity: "critical" | "high" | "medium";
    description: string;
    dimension: string;
  }>;

  topPriorities: Array<{
    action: string;
    impact: string;
    command: string;
  }>;
}
```

---

## Evidence Standing Logic

The evidence standing says how far the latest run's evidence supports its level. AMC computes it itself, so it is never a certification.

| Standing | Condition |
|---|---|
| **evidence_supported** | integrityIndex ≥ 0.9 AND maturityLevel ≥ 4 |
| **partial_evidence** | integrityIndex ≥ 0.6 OR maturityLevel ≥ 2 |
| **insufficient_evidence** | Below the partial_evidence thresholds |

---

## Use Cases

**AI Governance Reviews** — Share with your AI governance committee before deploying an agent to production.

**Regulatory Compliance** — Demonstrate EU AI Act Article 13 transparency obligations with a structured, evidence-backed report.

**Vendor Due Diligence** — Require transparency reports from third-party AI agent providers before integration.

**CI/CD Gating** — Generate and diff reports in CI to catch trust regressions before deployment.

**Incident Response** — When an agent behaves unexpectedly, the transparency report provides the baseline against which to investigate.
