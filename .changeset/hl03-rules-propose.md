---
"agent-maturity-compass": minor
---

New command `amc rules propose [dir]` (with `--json`). For each rule in the folder's instruction files that `amc shield scan-config` lists as advisory and reads as a rule about a command, it prints one native `bash` entry with a deny pattern per command (`^terraform\s+destroy(\s|$)` for ``Never run `terraform destroy`.``) to paste in place of the old entry and sign. Each rule is marked WOULD BE BACKED only when AMC's own rule coverage, run on the printed entry read back, says backed and the command check on that entry refuses the command by a deny pattern; otherwise it is marked STILL ADVISORY with what can still run the command, or NOT PROPOSED. Host rules get no entry: the output names each tool that can still reach the host and the allowlist entry that admits it. At most 12 rules are proposed per run. Nothing is written, signed or applied; the next steps are `amc tools sign` and `amc shield scan-config`.

freeze-exception: SH-TOOLS — amc rules and amc rules propose (HL-03)
