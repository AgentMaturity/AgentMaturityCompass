---
"agent-maturity-compass": minor
---

Timestamp authority revocation and reviewed reasoning memory (HP-44, HP-18).

- A trust list can carry `timestampRevocations`, offline revocation data for its TSA certificates, signed with the list. Token verification checks every certificate on the path: revoked at or before the token time fails (`TST_TSA_REVOKED`), not revoked as of the token time sets `revocationChecked: true`, and data that is stale or older than the token is not checked. `amc cert verify` exits 3 with `status: "tsa-revocation-not-checked"` in that case when the pinning list carries the block; without a block the verdict is unchanged. A revocation after the token time is reported and does not invalidate the token. AMC fetches nothing and reads no CRL or OCSP response.
- New reasoning memory writebacks are held as pending and are not retrieved until a person accepts them with `amc memory show <id> --accept` (or rejects them with `--reject`, which removes the text). Each decision is a signed ledger row with the item digest. `amc memory retrieve --pending` lists held items. Items written before stay active.
