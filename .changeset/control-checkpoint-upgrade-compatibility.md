---
"agent-maturity-compass": patch
---

Keep using the account-home checkpoints of existing workspaces when upgrading an installation with `AMC_HOME` set. New workspaces write flat checkpoints for compatibility with older readers. If the flat directory is full, AMC records a warning and can store the new workspace in a sharded sibling. Back up that sibling with the checkpoint root and verify that the rollback version can read its active kills and signed journals before starting it. The Guardrail Control State runbook describes offline recovery when two copies of one workspace exist.

Rolling back: on an install that sets `AMC_HOME` without `AMC_CONTROL_CHECKPOINT_DIR`, set `AMC_CONTROL_CHECKPOINT_DIR=$AMC_HOME/control-checkpoints` for every process before starting an older AMC. Older versions ignore `AMC_HOME` for control checkpoints and would not see the mirror of a workspace created after this upgrade.
