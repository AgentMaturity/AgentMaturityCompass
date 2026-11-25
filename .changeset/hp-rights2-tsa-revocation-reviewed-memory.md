---
"agent-maturity-compass": minor
---

Timestamp authority revocation and reviewed reasoning memory (HP-44, HP-18).

- A trust list can carry `timestampRevocations`, offline revocation data for its TSA certificates, signed with the list. Token verification checks every certificate on the path: revoked at or before the token time fails (`TST_TSA_REVOKED`), not revoked as of the token time sets `revocationChecked: true`, and data that is stale or older than the token is not checked. `amc cert verify` exits 3 with `status: "tsa-revocation-not-checked"` in that case when the pinning list carries the block; without a block the verdict is unchanged. A revocation after the token time is reported and does not invalidate the token. AMC fetches nothing and reads no CRL or OCSP response.
- New reasoning memory writebacks are held as pending. Retrieval no longer trusts an item's status field: an item loads only when its digest and artifact signature check out and a signed ledger row names it, either a person's accept (`amc memory show <id> --accept <digest>`, the digest `show` printed) or the one-time list of pre-gate items with verifying signatures, which `amc memory retrieve --record-existing` prints and a person signs by passing back its list digest. The newest signed decision per item wins. Until that list is signed, items written before this change are held. Reject (`--reject <digest>`) removes the text. `amc memory retrieve --pending` lists held items with the reason.
