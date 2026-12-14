---
"agent-maturity-compass": minor
---

Level evidence above "self-declared" now counts only for its own agent (methodology `2026.12.13-r230`). A row counts toward L2 or L3 of a question, and through them toward L4 and L5, only when it names the agent being scored and is not in the workspace's `system` session. With no scored agent nothing counts above L1. Such a row still counts toward L0 and L1 exactly as before. When an L2 or L3 gate fails and this rule refused rows, the gate's reason says how many, without naming any agent.

Scores can change. In a workspace with more than one agent, or one scored without naming the agent whose rows it holds, the four mapped questions (AMC-5.29, AMC-SCI-2, AMC-OPDISC-6 and AMC-2.15) no longer count another agent's rows or the system session's rows above "self-declared", so they can fall to L1 for the agent being scored. Name the agent to score its own evidence. A single-agent workspace scored for the agent its rows name, and a delegated child (whose rows carry its root agent's id), score the same as before.

Behaviour change: `POST /api/v1/score/run`, `POST /api/v1/score/formal-spec`, `POST /api/v1/score/adversarial` and the score-now step of `amc init` now score the workspace's current agent when no agent is named (`AMC_AGENT_ID`, then `.amc/current-agent`, then `default`), instead of always `default`. An agent named by the caller still wins, and it is normalised the way the CLI normalises agent ids. The routes that read a run report back (`GET /api/v1/score/latest`, `GET /api/v1/score/runs`, `GET /api/v1/score/run/{runId}`, `GET /api/v1/score/evidence-drilldown/{runId}/{questionId}`, `GET` and `POST /api/v1/score/compare`, and `GET /api/v1/score/report` with or without `{runId}`) resolve an omitted agent the same way, so a run made without naming an agent can be read back without naming one; before, they always read `default`.

`amc ci check`, `amc quickscore --auto` and `amc score industry-adjust` (with `--history`, or without `--score`) still score the agent named `default` unless `--agent` is given; pass `--agent` in a workspace whose agent has another name. Runs stored before the upgrade are not recomputed; score again to get r230 levels.

r229 manifest hashes are recorded as historical, so reports made under r229 still verify as historical. The validity preregistration (`spec/validity/preregistration-v1.json`) is re-pinned to r230.
