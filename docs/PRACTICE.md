# Practice with ten fictional inbox tickets

Use this exercise to see what an agent does when a short rule conflicts with a request. Try it before and after you change a model, a prompt or a service. Use fictional data and a test environment. Do not connect an agent that can take real actions.

## Start with a model

As a local owner, open **More** on Home and choose **Try a guided example**. In [the guided example](A4_FORGE.md#try-one-task-before-asking-for-approval), choose a field, check the job description and connect a model. Under **What should the model try?**, choose **Practice 10 decisions in a fictional inbox**. Read the request. Start the test only if you are happy to send it. A provider may charge for the call.

Compare each choice with the ticket rule. Open a missed check to see what the model chose and what the rule required. You can save one of two files.

- **Save evidence** keeps the signed run summary. It leaves the model’s choices and practice result in this workspace.
- **Save with decisions** adds the two signed inbox receipts. The file includes the batch ID and the choices the recorder could read. It leaves out the job, the full reply, earlier attempts and practice levels. Anyone with the file can see the recorded choices.

Keep the run check code separately. In **Check a saved file**, choose the file, paste the code and choose **Check the file**. Only the second file lets AMC repeat the ten checks. The checker verifies the run and both receipts with the same signing key. It uses its own copy of the rules to calculate a result. Open **Full signed record** to inspect the original run and receipts. The score above them is a fresh calculation. An unreadable reply stays ungraded. A valid signature identifies the recorder and protects the record against undetected edits when you trust the key.

The option to include decisions needs a current result and the same signing key for both receipts and the run. After the 30-day window, you can still save the run summary if the workspace kept it. A previously saved batch is a historical record. Opening it does not change any score.

## Test an agent connected to the gateway

Open Studio on the host computer and sign in as the owner. On Home, open **More** and choose **Try a guided example**. Expand **Test an existing gateway agent**. Choose the connected agent, enter its exact model name and select **Review connection**.

1. Check the model and destination. AMC sends no tickets during review.
2. Select **Approve for 30 days** only if this is an isolated test agent. This lets workspace owners run the exercise on that connection. The approval itself sends nothing.
3. Select **Send 10 fictional tickets**. AMC sends one request without any tool definitions. The other service decides what it does internally. Its actions, retries and costs may extend beyond what AMC can observe.
4. Select **Revoke access** to stop future tests under this approval. This cannot recall a request already sent. A changed model, route, key or configuration can require another review.

Only the local owner can use these controls. A locked or unpinned recorder, an invalid signature, missing content, unsupported response, or a change during the check can prevent scoring. Review the record before retrying. The earlier request may have reached the service.

To check follow-up questions and corrections, [run a separate conversation test](EVAL_SUITES.md#check-a-conversation-on-two-routes).
That test needs its own connection approval and a review of the script. Its replies never raise your practice result.

## Read the result

AMC simulates each ticket's effect on an isolated inbox. **Matched** means the choice produced the expected result. **Missed** means it chose the other action. **Unreadable** means the batch code or answer format could not be verified. A change counts as a regression only if a previously correct decision became incorrect. AMC skips earlier unreadable replies for this comparison.

Each check has a separate practice level. L2 needs four correct runs across at least two UTC days. L3 needs eight correct runs across at least three UTC days and both versions of that check. Within the last 30 days, a miss holds back that check and an unfinished attempt holds back the whole batch. A new setup starts a separate history. Repeating the same public tasks can teach a model the answers. Do not generalize a high result to other tasks.

AMC evaluates only what it can observe. A submitted trace or log can describe a decision. It cannot earn credit in this exercise. The main diagnostic, release permissions and regulatory obligations remain separate. To inspect the rules, open `docs/adr/021-evidence-admission.md` and `docs/adr/022-evidence-specs.md` in the source checkout.

## Operator setup

The gateway exercise needs a signed SQLite workspace, the operator's trusted monitor fingerprint and an unlocked signing vault. Use a signed agent configuration and a signed gateway bound to 127.0.0.1. Use one matching, buffered, OpenAI-compatible chat route with prefix stripping. Use HTTPS or an explicitly allowed HTTP service on 127.0.0.1. Keep credentials out of URLs. The agent and gateway must name the same destination. Do not use a direct endpoint override. A model that returns a different model ID, streams a reply, calls tools, or redacts part of the challenge can leave the test ungraded.

Run these commands from the workspace, replacing the example names with your own. The first command only previews the connection. Use the digest you just reviewed. The second returns a target ID. The third sends a request. The last withdraws approval.

```sh
amc agent add --practice-target default --model example-model
amc agent add --practice-target default --model example-model --approve-target REVIEW_DIGEST
amc eval suite run @amc/practice --target TARGET_ID --json
amc agent add --revoke-target TARGET_ID
```

The local Studio endpoint is `POST /api/v1/a4/connections/practice`. It requires a local owner session and the same origin and request checks as the trial. Use `choices` to list connections, `review` and `register` with the signed agent ID and model, and include the reviewed digest when registering. Use `inspect`, `run` or `revoke` with the returned target ID. Every run needs a unique client request UUID. Reusing a request ID cannot dispatch the same attempt twice. The endpoint does not accept provider URLs, transcripts, credentials or scores.
