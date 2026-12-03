---
"agent-maturity-compass": minor
---

New command `amc rules propose [dir]` (with `--json`). For each command read from a code span in the folder's instruction files that `amc shield scan-config` prints NOT REFUSED and that the native `bash` entry runs today, it prints one native `bash` entry with a deny pattern per command (`^terraform\s+destroy(\s|$)` for `terraform destroy`) to paste in place of the old entry and sign. AMC does not understand the sentences, so before the first sentence with a command it says so and asks the person to check that each sentence forbids its command; each pattern is printed beside the command and the sentence it came from. A sentence is marked WOULD BE REFUSED only when AMC's own check, run on the printed entry read back, refuses every command read from it and the command check on that entry refuses each new command by a deny pattern; otherwise it is marked STILL NOT REFUSED with what can still run the command, or NOT PROPOSED. Hosts get no entry: the output names each tool that can still reach the host and the allowlist entry that admits it. At most 12 sentences get a proposal per run. Nothing is written, signed or applied; the next steps are `amc tools sign` and `amc shield scan-config`.

freeze-exception: SH-TOOLS — amc rules and amc rules propose (HL-03)
