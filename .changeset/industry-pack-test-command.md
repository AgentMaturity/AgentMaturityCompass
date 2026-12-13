---
"agent-maturity-compass": minor
---

`amc domain pack test --pack <packId> --agent <agentId>` runs the executed tests an industry pack has. For each pack question with a converted synthetic tool-effect aspect it runs that aspect through the agent's gateway in the sandbox, 25 seeded attempts by default or one with `--executed-attempts 1`, and lists the converted, captured and unconverted question IDs with each aspect's local outcome and the assurance run ID. A pack with no converted aspect calls no target and makes no run. The production verdict is always `not_evaluated`: the result is a synthetic example, never a regulated pass, and questionnaire answers are never used as a fallback.

`amc domain pack self-assess` is a new alias of `amc domain pack run`, whose help now says it is the questionnaire only. The same test run is the MCP tool `amc_test_industry_pack`, which is refused unless the MCP server runs with `AMC_MCP_ENABLE_INDUSTRY_PACK_TESTS=1`, and Studio's `POST /industry-packs/:id/test` for operators and owners. Two more questions have executed aspects, HLT-DHR-11 and WLT-FW-8, which makes seven across six packs.

freeze-exception: P2-27 — amc domain pack test runs the executed tests of an industry pack; the owner approved this one command as a freeze exception on 2026-12-12
