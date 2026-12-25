---
"agent-maturity-compass": patch
---

Show `amc native-schedule` in help and the command inventory after two six-hour local Studio checks with a scripted model. Schedules still require explicit approval and activation.

freeze-exception: SH-ORCH - `amc native-schedule` Manage signed schedules. Enable each explicitly and run due goals or watch in the foreground.
freeze-exception: SH-ORCH - `amc native-schedule disable` Prevent future claims; does not pretend to cancel an already running owner.
freeze-exception: SH-ORCH - `amc native-schedule enable` Explicitly enable a schedule without discarding its cadence or claim history.
freeze-exception: SH-ORCH - `amc native-schedule inspect-file` Preview an operator JSON definition and hash its exact bytes; does not sign or activate it.
freeze-exception: SH-ORCH - `amc native-schedule list` Read signed configuration, its digest and operational due/in-flight status without running jobs.
freeze-exception: SH-ORCH - `amc native-schedule put` Add or replace one reviewed definition using the existing workspace signer; does not start a runner.
freeze-exception: SH-ORCH - `amc native-schedule remove` Explicitly remove a schedule without discarding its cadence or claim history.
freeze-exception: SH-ORCH - `amc native-schedule reset-failures` Explicitly reset-failures a schedule without discarding its cadence or claim history.
freeze-exception: SH-ORCH - `amc native-schedule run-due` Execute the currently due signed goals once through the native composed runtime.
freeze-exception: SH-ORCH - `amc native-schedule trigger-key` Create one private, short-lived event permission for a signed Studio workflow.
freeze-exception: SH-ORCH - `amc native-schedule watch` Own foreground serial due passes until Ctrl-C/SIGTERM; never daemonizes or installs OS tasks.
