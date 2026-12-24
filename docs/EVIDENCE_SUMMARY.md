# A summary of some days

Somebody asks what your agents did last week. You save one page and hand it on. The reader needs no AMC and no account.

Open **Evidence** and choose **Save a summary**. In a terminal:

```bash
amc evidence summary                                          # today
amc evidence summary --from 2026-12-01 --to 2026-12-07
amc evidence summary --from 2026-12-01 --out week.html        # another name for the file
amc evidence summary --json                                   # the data instead of a page
```

Both days count, in the time zone of the computer with AMC. One page holds at most 92 days.

## What the page says

- how many records, chats, questions to an AI and uses of tools there were
- who asked for a decision, and who decided what
- what AMC refused
- which settings of the workspace changed, from what to what
- what else changed
- what went out, as on the page [What leaves this computer](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/WHAT_LEAVES.md)

Each line has the time, how AMC knows it, and the first 16 characters of the fingerprint of its record. Look for the time on **Evidence** to find that record again. A table shows at most 300 lines and says how many are missing.

## What it does not say

The page holds no words of chats, no files and no keys. It shows what an auditor may see, also when an owner makes it: the name of a person who decided or who changed a setting in the browser, but not whose account somebody changed. Read it before you hand it on. It does not judge the work of an agent.

AMC checks the signature of each record in the page while it makes the page, and marks one that does not fit. The page itself has no seal. When the reader must be able to check the file alone, make a [case file](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/AUDIT_BINDER.md).

## Who can save it

Owners and auditors can, in the browser and with `GET /api/v1/days-summary?from=2026-12-01&to=2026-12-07`. In a terminal, AMC does it for a person and not for an AI.
