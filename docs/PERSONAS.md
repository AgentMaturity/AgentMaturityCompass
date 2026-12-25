# Guides by role

| You are | Read first | Then |
| --- | --- | --- |
| New to AMC | [Your first five minutes](FIRST_FIVE_MINUTES.md) | [Chat with an AI](CHAT_WITH_AN_AI.md) |
| Working alone on software | [Let an AI work in a folder](WORK_IN_A_FOLDER.md) | [Solo developer quickstart](SOLO_DEV_QUICKSTART.md), [checks in your pipeline](CI_TEMPLATES.md) |
| Building an agent for a team | [Build an agent](BUILD_AN_AGENT.md) | [Tests of an agent](EVAL_SUITES.md) |
| Looking after computers and servers | [Run AMC for a firm](RUN_AMC_FOR_A_FIRM.md) | [Platform engineer quickstart](PLATFORM_ENGINEER_QUICKSTART.md) |
| Responsible for security or rules | [Give an AI rules](GIVE_RULES.md) | [Security and compliance quickstart](SECURITY_COMPLIANCE_QUICKSTART.md) |
| Checking somebody else's agent | [Show an auditor](SHOW_AN_AUDITOR.md) | [What the evidence is worth](EVIDENCE_TRUST.md) |
| Choosing a tool | [AMC beside Claude, Codex, pi and DeepSeek Harness](HOW_AMC_COMPARES.md) | [Executive overview](EXECUTIVE_OVERVIEW.md) |

## Supply chain / logistics operator
You want:
- a reliable score for an agent that touches supplier risk, procurement, transport, carrier management, warehouse operations, or delivery exceptions
- a clear mapping from operations language to AMC's domain stations
- domain modules and gaps without reading the whole product manual

Start here:
- [Industry packs](DOMAIN_PACKS.md) and [sector packs](SECTOR_PACKS.md)
- [Supply chain](SUPPLY_CHAIN.md)
- [After the first score](AFTER_FIRST_SCORE.md)

First commands:

```bash
amc domain list
amc domain assess --agent <agent-id> --domain supply-chain
amc domain assess --agent <agent-id> --domain logistics
amc domain modules --domain logistics
amc domain pack describe --pack freight-3pl-warehouse
amc score operational-independence <agent-id> --domain logistics --json
```

Use `--domain supply-chain` for supplier risk, procurement, traceability, materials, food systems, and critical-infrastructure workflows. Use `--domain logistics` for freight, 3PL, warehouse, carrier, transport, and port-logistics workflows. Use `freight-3pl-warehouse` when you need carrier reliability, WMS integrity, exception management, traceability, SLA, EDI/API resilience, and cold-chain controls.
