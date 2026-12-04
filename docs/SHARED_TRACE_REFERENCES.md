# Share one trace receipt

A workspace owner can give a named local viewer a reference to one retained trace receipt. The viewer needs an active local login and a current grant for the exact agent and project. The owner and viewer run these commands from the same workspace.

1. Select the lease ID, event ID and event hash from the trace investigation.
2. Issue the reference for the viewer's user ID. Set the expiry to a Unix millisecond timestamp within seven days.
3. Give the returned reference ID to the viewer. The viewer opens it with their own private session file.

```sh
amc trace share issue --project "$PROJECT" --agent "$AGENT" --lease "$LEASE" \
  --event "$EVENT" --event-hash "$EVENT_HASH" --subject "$VIEWER_ID" \
  --expires "$EXPIRY_MS" --session-token-file "$OWNER_SESSION"
amc trace share open "$REFERENCE" --session-token-file "$VIEWER_SESSION"
```

The signed reference stores the recipient, scope, receipt identifiers and hashes, issuer, expiry and grant journal head. The recipient's session file stays private. Opening the ID rechecks the authenticated local user, current grant, original ingestion lease binding, signed ledger receipt, payload and session seal. It returns the current minimized projection for that receipt. This reader checks workspaces with up to 5,000 ledger events. An archived, pruned, unavailable or unverifiable source cannot be opened.

Revoking the grant stops future opens. Issuing the grant again requires the owner to create a new reference. The reference pins the entire workspace grant journal head, so a change to another grant also requires reissue. Ending a session stops opens through that session. Expiry ends access through the reference at the specified instant. Existing public-only snapshots and previously downloaded bytes have separate lifecycles. Revocation cannot withdraw those copies.
