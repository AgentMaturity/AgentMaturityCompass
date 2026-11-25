---
"agent-maturity-compass": minor
---

Meta-evolve (HP-39), experimental and unproven. The new command `amc evolve meta --packs <list> --holdout-packs <list>`
tunes one shared persona across several search packs and measures it on held-out packs that the search never saw.
Every run happens inside an ordinary evolve pack loop with its own journal, spent tracking, context pin and signed
receipt. Search-pack loops stop after select with the new verdict `SELECT_ONLY`: no test claim, no test run, and no
comparison claimed. The frozen winner is measured once on each held-out pack with the existing test claim and sign
test. The signed `amc.evolve-meta-receipt/v1` carries `experimental: true`. `amc evolve show` and `amc evolve export`
verify every pack receipt and recompute the meta outcome. A meta result lands only through `amc evolve propose
--meta-receipt`, one agent at a time, bound to the meta receipt digest. No real-provider evolve run exists, so no
benefit of meta-evolve has been measured. See docs/AGENT_EVOLUTION.md, "Meta-evolve".

freeze-exception: SH-OBS — amc evolve meta, the meta level of the evolution loop built under HP-39 of the harness-papers plan (lane 14 meta-evolve), and the --meta-receipt flag of amc evolve propose
