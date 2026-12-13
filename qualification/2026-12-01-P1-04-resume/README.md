# P1-04: native resume reconciliation qualification

The native ACP load case starts from a killed fixture process that applied one synthetic payment. Loading without a matching adapter records an unknown outcome before a turn, retains the block on subsequent dependent actions, and does not replay the payment. The Lighthouse suite separately checks the signed default reader when available, when its credential is missing, and when its GET fails. Its available-reader case observes GET-only settlement in a fresh process; neither refusal case replays the payment.

The initial focused Linux run passed all 23 tests. The wider run reproduced the resume timeout at 30.065 s in the interrupted-write case, which ran two serial child crashes and recoveries under one 30 s test budget. The unchanged-file and changed-file cases now each start one child and retain their original assertions. The two reported matrix failures did not reproduce in either run; both observed all 16 matrix cells, with zero duplicate effects and zero effects without a journaled intent. No matrix assertion or fault seam was changed.

The final targeted run's split-test timings and the aggregate fault matrix observations are in [observations.json](observations.json).

Local Node 22 and synthetic providers only. This is not deployed-provider evidence, a hosted CI result, or closure of G24.
