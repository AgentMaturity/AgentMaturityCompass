# Share a project trace in Studio

A workspace owner can share projected trace metadata with a named active local viewer, operator or auditor. A grant binds the workspace, the local user ID, one agent ID, one project ID and an expiration. The recipient can list spans, open a selected event, follow its Studio source link and download a page. To share a second agent in the same project, issue a separate grant. The user's existing workspace roles still govern all other routes. Users with the agent role, including mixed human and agent accounts, are ineligible. Workspace owners already have trace access.

## Issue or revoke

Use a signed-in local owner session. Obtain the recipient’s stable user ID from the workspace user registry. This example runs in the browser on the Studio origin. A hosted path prefix, if configured, belongs in the API base.

```js
const base = new URL("./api/v1/", document.baseURI);
const options = await fetch(new URL("native-tasks/options", base), { credentials: "same-origin" });
if (!options.ok) throw new Error("Owner session unavailable");
const { data } = await options.json();
const subject = { subjectUserId: "<local user ID>", agentId: "support-bot", projectId: "support" };

async function changeGrant(body) {
  const result = await fetch(new URL("trace-projections/grants", base), {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "content-type": "application/json",
      "x-amc-native-intent": "task-workspace-v1",
      "x-amc-native-csrf": data.nativeCsrfToken
    },
    body: JSON.stringify(body)
  });
  if (!result.ok) throw new Error("Trace grant request returned HTTP " + result.status);
  return result.json();
}

await changeGrant({ action: "issue", ...subject, expiresMs: Date.now() + 60 * 60 * 1000 });
// At the end of the review:
await changeGrant({ action: "revoke", ...subject });
```

Grant requests require a same-origin browser request, the session-bound CSRF proof and a writable workspace. Expiration uses UTC epoch milliseconds and must fall within the next seven days. The response contains the journal revision and whether the request changed it. An identical issue or revoke is idempotent. The pilot allows up to 1,024 current grants per workspace. The signed journal records the owner and the action. All successful mutations use the existing workspace signing policy and host-local checkpoint.

## Open or export

Send the recipient a link such as `/trace-investigation?agent=support-bot&project=support` or copy a span's scoped source link. A recipient signs in with their own session. The site checks session, active roles and the current signed grant at the start of the read and immediately before sending a successful response. Changing a URL, replaying a saved cursor or knowing another event ID grants no additional access.

**Download this page as JSON** exports the same verified projection page displayed in Studio. The public endpoint is `GET /api/v1/trace-projections/export`. Use the list endpoint’s agent, project, filters, limit and cursor. The SDK provides `reader.exportPage(query)`. Each page of a larger export requires a fresh authorized request. CLI access by a local filesystem operator uses the workspace operating system's permissions.

## Retention and recovery limits

- Revocation or expiry stops the next protected Studio read. A request that already released its response, a saved JSON page and an offline HTML file remain in the recipient’s possession. Distribute and expire downloaded files under your handling policy.
- Revoking an ingress lease stops future submissions under that lease. Historical signed projections already admitted under that lease remain available to authorized readers until retention or another data-handling control removes them. Closing a user session and revoking a read grant are separate operations.
- The source reader verifies each current projection and omits rows marked archived or pruned. A missing source detail returns HTTP 404 to an authorized user. The grant journal stores identities, scopes, decisions and timings. Its history and any independent signed derivative artifacts have separate retention lifecycles.
- The workspace stores signed grant history under `.amc/project-trace-grants`. The existing host checkpoint store pins that history to its canonical workspace path and signer. A missing revision behind a retained checkpoint, an untrusted signer or a copied journal without its host checkpoint prevents delegated reads. Keep that checkpoint store separate from workspace backups. After restoration, verify the checkpoint lineage and current user/session records before sharing. Rolling back both the workspace and its trusted host state together requires an independent newer checkpoint to detect. The local test covers rollback of the workspace journal with a current host checkpoint.
