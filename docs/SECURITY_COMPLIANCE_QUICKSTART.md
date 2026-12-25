# Review a record before relying on it

[Install AMC](INSTALL.md#option-b-from-github-development). Use a separate folder with made-up data.
Run `amc chat --provider stub --tools none`. Enter a short question, then type `/exit`.
This tests recording. No AI judges the question.

## Check what happened

1. Type `amc session check` for the chat and [`amc verify`](CHECK_RECORDS.md) for the whole folder. If AMC cannot verify the record, keep the files. Use `amc verify --repair` to read the options.
2. Compare the [recorder fingerprint](GETTING_STARTED.md#pin-your-monitor-key-once-per-workspace) with a trusted copy held elsewhere. A key from the same folder alone cannot establish trust.
3. Identify who supplied each fact. A person’s statement, a report from another program and an action AMC observed carry different weight.
4. Compare the answer with the original question. A valid signature can accompany a wrong answer.

## Decide what you can share

Read the [threat model](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/security/THREAT_MODEL.md) and [security guide](SECURITY.md).
Review the [case file instructions](AUDIT_BINDER.md) before sharing evidence.
A reviewer needs the right public key from a trusted source.
A score or signed file cannot establish legal compliance.
