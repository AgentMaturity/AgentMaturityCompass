---
"agent-maturity-compass": minor
---

New command `amc rules propose [dir]` (with `--json`). It prints one native `bash` entry with deny patterns (`^terraform\s+destroy(\s|$)` for `terraform destroy`) for commands read from code spans in the folder's instruction files that `amc shield scan-config` prints NOT REFUSED and that the native `bash` entry runs today, to paste in place of the old entry and sign. A sentence that holds one of the set-aside words (production, prod, staging, live, once, approved by, from the customer, from a user, third-party data) gets none. AMC does not understand the sentences, so before the first sentence with a command it says so and asks the person to check that each sentence forbids its command; each pattern is printed beside the command and the sentence it came from, with a line of the words AMC's check gives today for the commands and hosts it does not refuse. Hosts get no entry: the output names each tool that can still reach the host and the allowlist entry that admits it. At most 12 sentences get a proposal per run. Nothing is written, signed or applied; the next steps are `amc tools sign` and `amc shield scan-config`, which checks the signed file.

freeze-exception: SH-TOOLS — amc rules and amc rules propose (HL-03)
