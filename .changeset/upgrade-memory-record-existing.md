---
"agent-maturity-compass": major
---

Breaking: reasoning memory written before the upgrade no longer loads until a person signs for it. Run `amc memory retrieve --record-existing` (per agent, `--agent <agentId>`) to print the items and the list digest, read them, then run `amc memory retrieve --record-existing <listSha256>` with that digest. Items without a verifying artifact signature are left off the list and each needs `amc memory show <id> --accept <digest>`, with the digest `show` printed.

Until then a held item reads, in `amc memory retrieve --pending`: "no signed acceptance names this item and digest, and no list of pre-gate items was recorded (amc memory retrieve --record-existing)". An item left off the list reads "the item has no verifying artifact signature; accept it on its own". The list can be signed once per agent ("A list of pre-gate memory items for <agentId> was already recorded."), only while the items on disk still hash to the digest you read ("The items on disk changed since you read the list (its digest is now <digest>). Read it again."), and only by a person at a terminal. Lists over the item cap are refused ("More than <n> active items; review them one by one instead.").
