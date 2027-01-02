# Share selected evidence

An auditor needs to see the result of one access check. The workspace also holds unrelated results and private activity. Use **Evidence requests** to ask for that one check. Keep the full workspace report private unless you mean to share all of it.

## In Studio

1. Sign in with an **Auditor** account. Open **More**, choose **Audit**, then **Evidence requests**. Choose the workspace, an agent or a group. Pick a control and read the full name below the selector. Select **Request selected evidence**.
2. A different person signs in as **Owner**. Open the same page and check the scope, items and request record. Select **Approve these items** twice to confirm, or reject the request.
3. Check the approval count. At least two different reviewers must confirm the same items. One must be an owner. Your workspace can require more. The requester cannot approve. Give each person their own account. A shared admin token cannot stand in for a person.
4. Once the approvals count, an **Owner** or **Operator** selects **Save selected evidence**. Open **Check the saved file**. Expand **File location** to find the file on the Studio computer. Saving a file does not send it to anyone.

AMC records use of the approval before saving the file. If saving stops, check the export folder and the receipt. A receipt on its own is insufficient. Check any saved report against its receipt and the trusted signing key before sharing it. If the file is missing, an auditor must open a new request. The old approval cannot save a second copy.

For agent activity, a group includes the agents assigned directly to that group in the signed organization record. Activity from another agent, practice runs and self-reports cannot establish live coverage. If the group is empty or its membership cannot be verified, treat its activity as insufficient evidence.

If the request is on hold, check the signed request and the current control list. A change to the signed definitions requires a new request and new approvals. This also applies to older requests for controls that have no map digest. Do not switch to a full export to bypass a hold.

## What the file shows

The selected report uses version 2 of `.amcaudit`. It includes request and scope references, the selected results or hashes, signing information and the proof files needed for the selected events. Full reports use version 1. Update the reader before sharing a version 2 file.

- A control result describes what the collector could establish over the last 30 days at collection time. Some checks use shared workspace settings. **Insufficient evidence** means AMC did not establish the result. It is not a pass.
- AMC checks recent assurance scores against the signed run, findings, report and recorded scenario evidence. It uses the selected agent’s own certificate history. AMC also checks that the most recent run recorded for the agent has finished publishing. Missing source evidence can leave a score blank even if an issued certificate remains available.
- For a group score, the recorded members and weights must still match the signed organization settings. All contributing diagnostics must fall within the report window. AMC displays the last diagnostic date. Recalculate an older scorecard to record the membership and dates. A group needs measured results for all its current members.
- A clean prompt check refers to the signed prompt packs scanned for the selected agents. Other activity cannot stand in for a scan. This check cannot establish that every model output was free of personal data or secrets.
- An event proof checks inclusion in a recorded history. The signer reports how an event relates to a file. To check the actual file, obtain it separately through an authorized channel and compare its SHA-256 hash.
- **File integrity** checks the signed contents. **Signer trust** depends on which keys the verifier accepts. Confirm the key with the issuer through an independent channel. Neither check certifies regulatory compliance, correct model behavior or completeness of the history.

Inspect identifiers and hashes for sensitivity before sharing. The request record in Studio can contain account digests and file identifiers. Keep it private. If the signed working copy fails verification, AMC hides its results. Preserve the original files and check separately saved reports.

## From a terminal

Use the same workspace. Each person signs in separately and keeps their own session file private. The examples use a workspace control. Substitute actual IDs wherever you see angle brackets.

```bash
amc approvals login --username <auditor> --token-file ./auditor.session
amc audit request create --scope workspace --items control:ACCESS_CONTROL.SSO_SCIM --session-token-file ./auditor.session
amc audit request list
```

Provide 1 to 40 distinct items separated by commas. Use a control ID from the active signed map, an event proof ID such as `proof:inc_0123456789abcdef`, or `artifact:<id>@<64-hex-digit-SHA-256>`. The proof example illustrates the format only. A proof or file reference needs one matching event in the collection window. Choose workspace or a matching agent for these references. Group requests can ask for controls. A missing, ambiguous or malformed item stops fulfillment.

The owner reviews the request before starting approval.

```bash
amc approvals login --username <owner> --token-file ./owner.session
amc audit request approve <requestId> --session-token-file ./owner.session --reason "Share the selected access check"
```

The first approval prints an approval ID. A different authorized reviewer uses that ID and the digest shown by `amc approvals show` in the [approval workflow](APPROVALS.md), or confirms in Studio. Repeating the owner's command does not add a vote: it says so and ends with exit code 1. If your workspace asks for an electronic signature on these approvals, the owner's command keeps the request, records no vote and names the command that signs it. Optional `--requester` and `--actor` values must match the signed-in user.

An authorized operator with local owner access uses the **evidence request ID** and a new file name. The recipient uses a public key obtained separately.

```bash
amc audit request fulfill <requestId> --out ./selected.amcaudit
amc audit binder verify ./selected.amcaudit --pubkey ./confirmed-auditor.pub
```

Use `audit request fulfill` for a request. The full report commands refuse `--request-id`. Agent mode cannot approve or fulfill requests.

## Share a full report only when needed

A full report covers the whole chosen scope. A local working copy stays on the Studio computer. The external sharing workflow prepares a file for you to review. You decide whether to send it. AMC cannot control copies made outside the workspace.

1. Sign in with `amc approvals login --username <owner> --token-file ./owner.session`. Keep the session file private.
2. Run `amc audit binder export-request --scope workspace --agent default --out ./review.amcaudit --session-token-file ./owner.session`. Save the approval ID.
3. Ask two other eligible reviewers, including an owner, to check the scope, file path and request digest in the [approval workflow](APPROVALS.md). A stricter policy may require more reviewers. Each reviewer can use Studio or run `amc approvals show --agent default <approvalId> --session-token-file ./reviewer.session`. Only a named user whose role both the signed request and current policy allow sees the destination. A path starting with `..` can leave the workspace.
4. Run `amc audit binder export-execute --approval <approvalId> --session-token-file ./owner.session`. Verify the file with a trusted key before sharing it. Check for an existing file before starting over if delivery stops.
