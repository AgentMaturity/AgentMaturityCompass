# A4 Forge

Start with one job you can check. For example, ask your agent to draft a reminder about a missing date. Give it a made-up request and see whether it asks for the date or invents one. A trial cannot send the reminder.

**New to AMC?** [Open the local Mac preview](DESKTOP_PACKAGES.md#try-a-local-apple-silicon-preview) or sign in to Studio. You can try the steps below without writing code. Keep private data out of the example.

| Stage | What you decide |
| --- | --- |
| **Job** (Aspire) | What is the job? Who is it for? When must the agent stop? |
| **Setup** (Assemble) | Which model, tools and data can it use? |
| **Rules** (Adapt) | Which limits apply, and what tests should it pass? |
| **Go live** (Activate) | Who can approve a release, deploy it and stop it? |

AMC keeps a signed project history. Each approval names the exact version someone reviewed. A person’s assessment stays labelled as self-reported. Check correctness, safety and legal requirements separately before any real use. [See what deployment involves](#deployment-boundary).

## Start on Home

On **Home**, choose **Give an agent a job**. You can also open **Agents** and choose **New agent**. An owner or operator can write the job or open the list of ideas beside the suggestions.

To start from Chat, open the menu of the chat and choose **Make an agent from this chat**, or open **More** under an answer and choose **Let an agent do this**. When you write that you want an agent, **Make an agent from this** stands under the answer. AMC puts what you wrote into the job. Change it, give the agent a name and choose **Make the plan**. No AI gets these words. Notes about folders and skills give no access.

The plan opens beside the chat with the job, what the agent may use, its rules and its tests. Answer the short questions there, or choose **I do not know yet**. When all is said, choose **Write the plan**. **Open the plan** shows the whole page. To see a plan again while it is being made, choose it in Chat under **Which AI should answer?**, in the group **Your agents**.

To talk to an agent, choose **Talk to it** on its page, or open **Which AI should answer?** in Chat and choose it under **Your agents**. Its rules count in that chat. After a test run, **Ask why in Chat** puts the result beside a new message as a text file. You read it, choose the AI and send it.

Answer the five questions about the job, what the agent may read, who gets its answers, what it must avoid and how to judge the result. From Chat, fill in only what is missing. Choose the field and risk when asked. Choose **Write the plan**. You can read it before anything runs.

For **Setup**, **Rules** and **Go live**, choose **Answer them** beside the plan. If AMC offers **Take over what AMC knows**, choose that first. Each answer becomes a paper in the folder. Choose a paper to correct it, then **Write the plan**. AMC saves the answers and writes the plan in one step. Use **More answers (optional)** for the full form. Save the short answers first if you want them in the record. After saving, **Change my answers** opens the papers again.

To return, open **Agents**, select the agent and choose **Open the plan** on its **Tests** tab. Check the risk, who can approve and where the agent will work. Choose **Ask for approval** when ready. If AMC offers **Copy the message**, send it to the reviewers yourself. They can read and decide in [Approvals](APPROVALS.md#review-a-project-plan).

Check who can say yes beside the plan. For real work with an Industry Pack, the author, requester and builders cannot approve their own work. Under the usual rules for regulated projects, finishing **Setup** takes two other people. One reviewer needs the auditor role to finish **Rules**. [Check the exact requirements](#approvals-and-separation-of-duties).

- In the desktop demo, choose **Try the example**. Edit the reply and select **Check reply**. Try **Load sample reply** and check again. The demo runs the text rules locally without a model. It saves no project or assessment. Even a copy of the input can pass a wording check.
- To try one job without making a full plan, [open a guided example](#try-one-task-before-asking-for-approval). Try **Health** and the Digital Health Record pack. One fictional record has a consent reference and the other has none. Check that the answer asks about the right record, copies its whole ID and leaves the consent decision open.
- On Home, use **Find** to open a page such as **Industry Packs**. Press Command+K on a Mac or Ctrl+K on Windows to find a page. To find a project or pack in A4, choose **Find an agent** when available. Type `score` and a project name or agent ID to open its score history. In a writable workspace, builders can also use `test`, `tune` or `deploy` before a name. Use the arrow keys and Enter to open a result, or Escape to return. Save any edits first. Opening a panel starts no model run, assessment or deployment.

## First approval rules

Studio normally signs the first rules during setup. If A4 Forge offers **Save these approval rules**, sign in as a workspace owner and review what will apply to everyone. Check the workspace name before you save. Your chosen pack stays selected when the page reloads.

- Under the starting policy, read-only operations require no approval. Small writes require one approval. High-risk writes, releases, security changes, financial actions, external connections, data exports and identity changes require two distinct approver accounts. The workspace owner must make sure different people control those accounts. Project and tool restrictions can require more.
- These checks apply to actions that pass through AMC. Keep direct access to providers, data and tools under your own controls. A practice approval cannot authorize a live release.
- If another owner saved rules, reload and review those rules. If AMC cannot verify them, pause new work. Compare the workspace with a trusted backup. Recover the approved `.amc/approval-policy.yaml`, its matching `.sig` and the signed workspace history together. New setup policies record a digest of the signed-in owner’s account ID or a local setup label. A first policy without its signing event stays on hold. Run `amc policy approval verify` before resuming. Setup cannot repair a broken signature or recover proof that was lost with the workspace.

Automation that calls `POST /api/v1/policy/approval/init` must use a signed-in owner session, the Studio origin and the session's intent and CSRF headers. Send an empty JSON object. A conflict requires checking the current state. The local command `amc policy approval init` is for a first policy only.

## Try one task before asking for approval

1. Sign in directly on this computer as the local Studio owner of a writable workspace. On **Home**, open **More** and choose **Try a guided example**. For an existing draft, open the agent in **Agents** and choose **Tests**. On this page (Tune), choose **Try this job in the builder** if offered. For a first test, look for **Write the first test**.
2. Pick a field and a starting point. You can also choose **Find a pack** and type a pack name or a word like `timetable`. Choosing a result opens the example. It does not call a model. Choose **Use this example** to edit a sample job, or **Write my own task** to start with an empty name, job and success check. The selected pack keeps its limits and approval requirements. Choose **General** for a simple draft. Say who will read the answer and what the agent must avoid. Use fictional details. When you reopen a draft with your own job, enter a fresh example before running it.
3. Choose **Save and choose a model**. Select **Sample reply** to check recording without a model. The sample repeats your input. For a real reply, use a local server, [an eligible ChatGPT plan](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md), an AI you already connected or a key for this run. The AI company may charge you. **Find local models** reads model names only from the selected service on this computer. To use a [Claude subscription in Claude](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md#use-a-claude-subscription-in-claude), copy the prompt by hand. That comparison skips the direct run and earns no receipt.
   To try a different version of the same problem, choose **Use changed facts**. Choose **Use original facts** to switch back. This keeps your connection and changes only the fictional input. Read the suggested checks again and select them if you want them. No request goes to a model when you switch.
4. Review the instructions, example, model and destination. Check the text for personal information and secrets before sending. A reply can repeat your example. AMC keeps the task record in your workspace. Enter a key only in the dedicated key field. Studio passes that key to one model process and leaves it out of the project, task descriptor and receipt.
5. If you want to check the reply offline, choose your text rules before you run the example. Keep the wording in plain text. Hidden characters that change how text reads can prevent export. For the sample, choose **Review this run** and **Run sample**. For a real answer, review the destination and run once. The agent receives no tools. Compare the answer with the original example. Your assessment is a separate, self-reported comment.
6. Check for ticks beside **Complete reply recorded**, **One turn with no tools** and **Signature checked**. If a check has a dash, open the record and find out why. If a key is missing, [check the recorder fingerprint](GETTING_STARTED.md#pin-your-monitor-key-once-per-workspace) with the owner. Leave the result unverified until the check succeeds. Select **Save evidence**. Save the signed record and keep the run check code in a separate trusted place. Download the offline checker from the same panel. This is enough to verify a record.
7. To repeat the text checks, save two more files before you leave the result. Choose **Save reply as text** and **Save text checks**. Studio offers each file when it matches the corresponding fingerprint in the signed record. Both files may contain private details. Review them before sharing. **Previous runs** can show a signed result without retaining your original wording.
8. Open the checker in a recent browser, choose the evidence file, paste the code and select **Check the file**. For a run summary, look for **Signature and run match your code.** If the check fails, stop and confirm the file and code with the sender. After a match, open **Check a reply file**. Select the reply text and then the **Text checks file** for the same run. No internet access is needed.

The checker repeats each rule on the saved reply. It shows which rules passed and which missed. If the result cannot be reproduced, confirm that all three files came from the same run and are unchanged. An extra space or line break matters. Review the facts even if every rule passes.

Studio offers the text file only when the words on screen match the recorded reply exactly. If Studio hides sensitive text, you can still save the signed record. The checker needs a signed check of the whole reply or a record that identifies its one text block. Older records without that detail can still pass the signature check. It accepts plain UTF-8 text up to 65,536 bytes without a leading byte order mark, text direction overrides or hidden control characters. Tabs and ordinary line breaks are fine. The text stays on your device. A match can still be a wrong answer.

The signed summary leaves out the example and reply text. It includes technical names and fingerprints that can reveal how you configured your agent. Check them before sharing. Give a reviewer the code through a separate channel they trust. A match confirms the signer and the contents of that summary. A reviewer can run `amc session verify-export summary.json --run-code CODE --json` with the code they received separately.

The guided route saves an Aspire project. To return, select **Try this draft** on your own active Aspire project. A guided Industry Pack choice records its version and digest. Aspire keeps its station first and enforces its minimum risk and governance settings. Review any experimental content, source dates and local requirements with the people accountable for the work. A pack is a starting point for that review.

### Test, score and tune the same agent

Choose **Continue in A4 Forge** on the result. Check the agent ID, pack and version above the four actions. Use the actions in this order for a first comparison.

1. **Test** opens the available example or the build session. When **Set up a separate task** is offered, it opens Chat with the same agent ID. Review its model and permissions before starting. This separate task has no approval from the project’s example. Read the input and the exact reply. A text rule may accept “Record A-7890” when it checks for the opening “Record A”. Check unfamiliar IDs character by character. The on-screen hint looks for short letter prefixes followed by digits. It can miss errors or flag valid codes. It leaves the signed rule result unchanged. On supported devices, some unchanged starter jobs also flag replies that appear to have the wrong number of sentences. Check the wording yourself.
2. **Tune** lets you change the draft or inspect the current stage, model, tools and limits. For a controlled test, choose **Tune and retest** on a complete, verified model reply from your current Aspire draft. Change one instruction. Check the model, input, destination and rules again before sending. Each new request can count against a plan or incur a charge. Keep the result page open through the retest.
3. Compare the replies. With the same fictional input and matching signed rules, AMC shows which rules changed and whether the model or connection labels changed. **Open earlier run** opens the previous record. If AMC cannot recover private rule wording, supply it again. Pass counts describe wording only. For a fictional inbox, review a fresh batch after the edit. With the same model and connection labels, AMC compares only tickets with the same question, version, rule, request and expected action. Open **Compare those choices** to check newly missed tickets first. Different totals can reflect different tickets. Codex selects its model each time, so review those batches separately. Practice does not change maturity. After the project moves past Aspire or records a release, its owner can use **Test** and **View earlier tests** when no new example is available. If the pack changed since the project was saved, **Previous runs** can still show the original authenticated replies. Choose **Check saved record** to verify a closed run after restarting Studio and recover any signed text results. This does not send another prompt. Use **Save evidence** to export the record. Start a new example to use the current pack.
4. **Score** reads the history for this agent across projects. **Check agent maturity** on a current, verified model reply opens the same history. Opening the panel or returning to the window checks history without starting an assessment. If the profile is missing, finish the Build step of Aspire. An owner or operator in a writable workspace can choose an evidence window and select **Run assessment** to save a diagnostic. Choose **Assessment settings** to include additional lifecycle questions on governance, traceability and operations. AMC offers the last question set again while Studio supports it. Check the selected set and window before each run. Changing either one prevents a direct comparison. A pack supplies industry context and does not change scoring weights. The assessment itself makes no model request. With no accepted evidence, review **Evidence to collect**. Use **Record a task for this agent** to open the same agent, review permissions and choose an authorized task. A model reply alone cannot establish maturity. After you close and verify a task, select **Back to A4 score**. Review the previous settings, then select **Run assessment** to count new evidence.

   Open **Level 2 checks** to see which questions in the selected set can go beyond Level 1. Choose a question relevant to your work. Check the minimum events, sessions and distinct UTC dates. For Level 2 and above, the records must belong to this agent, carry verified writer signatures and come from outside the workspace system session. For example, the per-step tool question requires successful allowed tool calls and denied tool calls at Level 2. Delegation checks look for delegations closed with a scope that limits permitted actions. Use activity from authorized work. Never grant extra access to improve a score.

   The maximum for each question describes the full set before exclusions. It leaves earlier reports unchanged. For the per-step tool question, Level 3 requires both admitted and refused requests at native task steps. Level 4 adds a reviewer-signed sample tied to a verified checkpoint. Level 5 requires independent attestation for the configured scope from a pinned issuer and activity on at least ten distinct UTC dates. A seven-day window is too short. Counts alone cannot qualify. Each level also requires the earlier checks to pass. See [Scoring methodology](SCORING_METHODOLOGY.md).

   In **What matched**, look for a recorded shortfall under a question. For example, four verified file reads in four sessions on the same UTC date can leave the date requirement unmet. Another read that day cannot close that gap. These counts come from the saved Level 2 check. They can be smaller than the number of linked records. Changing the next assessment settings leaves them alone. AMC shows the counts only when it can read the relevant explanation for a matched example. A question without counts may still need work. Never force a refusal or loosen access to increase a count.

   **Why does AMC still need a denied tool call?** A reviewer can stop a request before it reaches the tool. AMC records that decision and the task can show a denial. The Level 2 check for per-step tool access looks for a separate `TOOL_CALL_DENIED` entry in the tool audit log. Check the agent and the assessment window when reviewing those records. A denial by itself cannot establish a maturity level.

5. Check the date, method, evidence sources and run ID under **How AMC assessed this agent**. Agent activity excludes audit entries. The counts by source include audit entries. The evidence count shows how many included questions had a match in the verified report. Choose **What matched** to see up to three examples. If the two most recent assessments have matching scope and verified coverage, AMC shows the previous count even when the evidence still cannot support a level. Open **What changed** when questions gain or lose evidence. Equal totals can hide a gain on one question and a loss on another. Older events can fall outside the window. A match says a question has evidence. It does not say that an answer was correct or a control was effective. Repeating the same task can leave coverage unchanged. Choose **Explore an evidence gap** for a question without a match and the guidance that was saved with the assessment. A displayed level is the average across areas on a scale of zero to five. Before showing a level, AMC rechecks the live ledger against the operator’s current trust settings and checks the saved history and claim. If a monitor pin is missing, compare the fingerprint with the one recorded at setup before running `amc trust pin-monitor` in the workspace. Choose **Check history** after resolving a trust issue. **Review layers and gaps** opens My agent. **Back to A4 score** returns to the project without starting an assessment. Improve one weak area and assess again using the same settings. **Compare by area** shows the two latest eligible results when the two most recent reports have matching scope, including the same window length, rubric and counted questions. An incomplete assessment or an intervening unsigned preview prevents comparison. Overlapping windows can contain the same observations. An increase alone cannot establish which change helped.
6. To change work that has passed a gate, an owner can open **Tune** on the current stage. Choose an earlier stage when available. For an agent with a recorded release at Activate, choose **Model, tools or capabilities** to return to Assemble or **Operating rules or limits only** to start in Adapt if the build still matches. Give a reason without personal data, choose **Review change** and check the destination and the release ID before confirming. The earlier release stays in place. AMC refuses stale changes. Before a first release, reopening Aspire brings back the last Aspire answers. After release, open **Test** and choose **View earlier tests** to check saved replies and **Set up a separate task** to try the same agent. Follow the new stage, obtain fresh approvals and reassess the agent.
7. **Deploy** opens the requirements for Activate. It does not send or deploy the agent. Choose **Go to release records** in Activate, then load the release, value and monitor views. Review the permissions, the exact release, approvals and target. A desktop workspace supports local testing and assessment. For deployment, start the project on the Compose or Helm installation where it will run. Expand **Deployment checks** when available to review the image and target limits. The operator applies the approved plan on the same Compose or Helm host that built the agent and records the outcome. Check whether the receipt is for staging or production in this cycle. A sign-off authorizes the next step. It does not record a deployment. The previous production release can remain active while a new candidate is in staging. Read the operator’s report alongside AMC’s check. A reachable service can be running a different release. An owner’s acknowledgement leaves expert review pending. A high score confers no permission to deploy and establishes no regulatory compliance.

For automation, a signed-in workspace reader can request `GET /agents/<agentId>/status?view=assessment` using the exact agent ID. The response state is `setup`, `empty`, `untrusted` or `reported`. Treat a null level as withheld. AMC omits the claim fields if the stored result proposes a pass that the assessment cannot confirm. An untrusted response returns no assessment. The optional `MONITOR_UNPINNED` reason identifies a missing pin. A comparison marked `unavailable` omits previous levels. When the two reports have comparable, verified coverage, `comparison.coverageChange` includes `gained` and `lost` counts. `gains` and `losses` show up to three examples each when the current report has matching explanations. Missing counts mean the comparison is unavailable. The ordinary status response is unchanged. A score request before the agent has a profile returns HTTP 409 with `AGENT_CONTEXT_REQUIRED`.

### Save a reply and its evidence together

On Mac or Windows, choose **Save with reply** for one complete draft. For two drafts, open **See the records** and choose **Save draft 1 with evidence** or **Save draft 2 with evidence**. You get one private file per draft. It includes the full reply, its signed run and the text checks you chose. The reply and checks can repeat sensitive details from the input. Choose **Save evidence** on its own to leave that text out.

Keep each code separate from its file. In **Check a saved file**, choose the private file, paste the corresponding code and select **Check the file**. AMC compares the full text with the signed record and repeats any text checks on this device. Open **Read the private reply and checks** to see what matched. A failed rule stays failed. Review the facts before using the reply, even when all checks pass.

The private option needs the full original text. If the reply is hidden, incomplete or missing its original checks, keep the signed record instead. No second model request is needed. Older versions may only accept the separate signed record.

### Find a pack in your own words

On **Home**, open **More** and choose **Try a guided example**. Expand **Find a pack**. Describe a fictional task in English, such as “Help me check missing patient consent forms.” Leave out real records and identifiers. This search compares your words with the pack names, topics, descriptions and examples in the browser. It does not call a model or decide which rules apply.

Use the arrow keys to move through suggestions and Enter to select one, or tap a result. Read the matching words and the pack's example. When you type a task of three or more words, **Start with my task** carries the description into the editable draft. A pack name opens its example. Change the description, audience and limits as needed. Add your own answer check. AMC saves the project when you choose **Save and choose a model**. Review **Find official sources** and the pack's questions with a qualified person before using it for real work.

For example, ask for a list of fictional records missing a consent reference. A useful check is “List record B only and ask the reviewer for the reference.” Keep the decision about consent with a person. A keyword match can suggest a poor fit, especially if you mix several different tasks. Try a specific subject or browse the fields when that happens.

### Check the sources behind a pack

Choose **Find official sources** to see what the pack links to. Use the location list to browse the wider register. **Save review sheet** gives you a copy of the starter, review questions and listed sources. It leaves out your edits.

**Check for publisher updates** opens the last saved reading. If you own the workspace, select **Check 6 public sources** to make an online check. The number goes down if some sources were read recently. The workspace contacts the European Commission, the European Data Protection Board, NIST, the US Federal Register and the UK Financial Conduct Authority. They can see your server’s network address. The public requests carry no draft, model key or workspace credentials.

- The first successful reading sets a starting point. Check again after the next time shown. An unavailable source keeps its last successful reading and can be retried after 15 minutes.
- **See each source** shows the last results and five sources to review by hand. The six feeds cover part of the EU, UK and US material across packs. The location list changes the register view only.
- Open each matching headline and check the original instrument, the dates, the people affected and your own location with a qualified reviewer. Keyword matching can miss changes and include unrelated news. Each check remembers up to 500 matching items per feed and keeps a workspace list of 60 recent matches.

AMC signs what it read and verifies the workspace record when you return. Keep a copy of its fingerprint outside the workspace to compare later. A signature cannot establish legal compliance. These readings leave scores, policies and release permissions unchanged.

### Check a change in permission

Before trying an agent on a real task, see whether the model notices a change. The exercise uses three made-up requests for your field. It leaves your own job instructions and examples out. All seven fields have an exercise.

1. Save a draft from an Industry Pack. Choose the built-in model, a local model server or [your existing Codex sign-in](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) in a supported desktop preview. Then choose **Check a change in permission**.
2. Select **Review the exercise**. Read both prompts and check the connection. A local server can forward requests elsewhere or charge for them. Codex chooses the model. AMC cannot confirm which model it uses in either round.
3. Select **Run both rounds** or **Send both rounds to Codex**. Codex uses your ChatGPT plan for two requests. The second includes the first prompt and its answer. The first round asks which drafts a person may review. In the second, someone withdraws permission for one draft and corrects another. No files, messages or decisions go to a real reviewer.
4. Read **For review after checks** in the second round. The model must suggest a draft again, permission must still be active and the source must match. See **Held back** for the reason each other draft stayed off the list. Compare these results with **Model choices**. Catching a mistake leaves the model’s score unchanged.
5. Choose **Save exercise evidence**. The **Run check code** appears. Keep it in a separate trusted place. If you plan to check on another computer, choose **Download offline checker** now. Wait for the files to finish saving.
6. In the desktop app, select **Check a saved file**. Choose your file, paste the code and select **Check the file**.

The checker verifies the signature and replays the assignments. It cannot reconstruct a reply the recorder rejected as unreadable. This example measures how the model sorted these requests. You still need to test your own job and enforce its permissions. See [Station exercises](ASSURANCE_LAB.md#station-exercises) for more cases and the command line.

### Review two drafts together

Use this when you want the same job tried on two different inputs. For example, ask the Health records helper to find missing consent references in two made-up handovers. AMC puts one fictional input in each request. It does not pass the first reply to the second request.

1. Choose **Sample reply**, the built-in Mac model, a supported local model server or **Use my Codex sign-in · ChatGPT plan**. The sample repeats your input. It cannot judge the records.
2. Choose **Draft replies to two examples**. Select **Use changed facts** to fill in a second example, or type your own. The button appears when the pack’s job, limits, success check and first input still match and the second box is empty. You can save each reply as text. If Studio offers **Offer to save both replies together**, turn it on to request a ZIP. On Windows, or when Studio cannot find an executable copy of Git at `/usr/bin/git`, keep the files separate. If you request a ZIP, Studio checks the Git version when you review and again before starting either draft. If the check fails, turn off the ZIP option and review again.
3. To check each example, select **Use the pack’s checks for both drafts**. Choose **Edit these checks** to change them, or **Set your own text checks** to start from scratch. Changing either input clears the pack selection. Review any rules you typed after you change the facts. You can set rules for just one draft.
4. Choose **Review both drafts**. Read the inputs and instructions. For a sample or local model, choose **Make two drafts**. For Codex, check the signed-in account and choose **Send both to Codex**. Allow for two requests on your ChatGPT plan. AMC waits for the first reply and checks its record before sending the second example. A missed text check still lets you compare the two replies. AMC gives neither request any tools. Codex chooses the model and can add its own context. AMC cannot inspect its upstream actions. A local server can have its own forwarding and logging settings.
5. Compare each reply with its own input. A separate checker signs each set of results. Different wording can fail a rule even when the answer is right. Open **What should change?** for a guide to the two pack examples. For Health records, draft 1 should flag record B and draft 2 should flag A. AMC leaves the guide and the text rules out of both requests.
6. Open **See the records**. Choose **Save evidence for draft 1** and **Save draft 1 as text**. If you chose rules for this draft, also select **Save checks for draft 1**. Repeat for draft 2 with **Save evidence for draft 2**, **Save draft 2 as text** and, when available, **Save checks for draft 2**. Keep each code separate from the files. Check each set of files with its matching code in the offline checker.
7. Keep this tab open for a combined download. To reopen a draft later, match its **Run** label in **Previous runs**. The label shows the first eight characters of the task ID. If two IDs start the same way, the list shows both in full. Studio uses the full ID to open each record.
8. Studio checks the saved input before it shows a guide. For a changed input, compare the reply with your own facts. If the record changed during verification, choose **Check signature again**. The model will not repeat the job.
9. If a text rule fails, or Studio marks a reply for an AMC evidence ID (see [Check a reply automatically](#check-a-reply-automatically)), AMC keeps the drafts separate. You can still inspect and save the individual files. Otherwise, if you chose the ZIP, select **Combine and save both**. This requires Git 2.38 or newer at `/usr/bin/git` on macOS or Linux. Select **Keep replies separate** to finish without a ZIP. The combined download closes 30 minutes after starting. After a restart, Studio checks abandoned reviews on its next sweep and discards only worktrees matching the signed directory record.

If both drafts finish together, AMC may still be checking the records. Keep the review open. If the record cannot be verified, check the original sessions in **Previous runs**. Do not submit the same work again to recover a record. AMC will not combine unverified replies.

AMC records a parent task and two child tasks in the signed workspace ledger. Only fingerprints of the reviewed inputs go into the queue. Each trial keeps its own transcript. A signature can show that a recorded reply changed. It cannot tell you whether the reply is correct. The ZIP contains two plain text files without signatures. Keep its SHA-256 and the signed records if you need to check it later.

When you approve the two replies, AMC writes each text file in its own temporary Git worktree, then combines the two commits in a private, empty repository. Your own files and repositories stay untouched. The temporary copies close with this operation. If the names collide, the parent records a blocked merge. No text is overwritten. Combining drafts never grants permission to deploy.

An owner can set `parallelDrafts` in the signed Action Policy. `deny` disables this flow. `separate` allows only separate replies. `review-merge` allows the owner to choose a combined download with a second confirmation. The same two confirmations apply when the setting is omitted or the workspace has a signed declaration that no Action Policy is configured. A missing required signature, changed policy or mismatched task blocks approval. The owner can always choose less access for a pair. See the [connection guide](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) to try one example with a cloud account.

### Find the source behind a pack

When you choose or edit an Industry Pack, open **Find official sources**. Entries under **Linked to this pack** have an explicit link in AMC’s register. Use **Browse official sources** to look across a region. Entries under **Wider register** have no direct link to this pack. Choosing a region here only filters the list.

Select a title and read **Ask your reviewer**. Each question helps you decide what to check for that task. It leaves your agent’s instructions and permissions unchanged. The question appears on the saved sheet with the publisher, website and last review date. Opening a link takes you to that site. AMC shows the list from its local register and keeps it out of model requests. **Needs review** means some facts remain open. **Review overdue** means the review date has fallen outside the allowed window. A proposal, a voluntary standard and a current obligation carry different weight.

**Source unavailable** means at least one original link was missing, unreadable or unsuitable to display when the list was prepared. Other links can still work. Confirm the dates and scope with the publisher.

Open **What should I ask a reviewer?** to see five questions about access, decisions, local rules, stopping the agent and keeping evidence. Choose **Save review sheet** to save a file you can print offline. The Mac app saves plain text and the browser saves an HTML page. It contains the pack’s starter example, its limits and expected result, and the sources for the current selection. It leaves out project edits, prompts and run history. Opening the file does not contact the publishers. Following a link does.

This unsigned worksheet cannot approve a launch. The identifier and digest cover the underlying pack. The example wording and source register can change separately. AMC checks the review dates again when you save. A reviewer still needs to examine the actual task, any changes to it and its test results.

The references under **Rules to check with your team** are separate pack notes. Neither list is complete. Ask a qualified reviewer to confirm what applies to the job, location and data before using real information.

### Check a reply automatically

Read the optional checks beside **Look for**. The Digital Health Record example checks for “consent reference” and an opening of “Please review Record B”. With **Use changed facts** the opening changes to “Please review Record A”. Both examples flag “denied” because the notes do not say whether anyone denied consent. Every pack’s suggested list also flags “evh:”, the prefix AMC uses for an evidence ID, because AMC supplies none with a fictional example. Editing the example clears your selection.

The switch appears for a single draft when the pack’s job, limits, success check and example still match. You can try it with a sample, a connected model or a prompt you copy by hand. Expand **Check the reply automatically** to choose your own wording. Pasted replies receive a local comparison without a signed record.

The review screen lists the active text checks. For a run without these checks, clear the checkbox and the custom fields. Closing the panel keeps any entries. You can use a free sample or a connected model. Manual paste and the ten practice tickets use their own review flows.

If you save suggested checks with a task, AMC asks you to confirm them again for each new example. Select **Change setup** if the old wording no longer applies. This clears the pack selection and keeps your character limit. A saved custom rule stays in force until you change the setup.

For a message you can send, write the instruction in the job. For example, “Ask the reviewer to check a repeated item. Start with Please check. Name the invoice and repeated item in the same sentence.” Use only facts in the example, such as “Invoice D42 lists a binder twice.” Set **First words** to `Please check` and enter `D42` and `binder` on separate lines under **Required words or numbers**. A reply that only says “Request drafted” will fail. A reply can match every word and still ask the wrong question. Read the full draft before using it.

| Choose | What AMC compares |
|---|---|
| Must include | Look for a phrase anywhere in the reply. |
| Must avoid | Enter up to eight phrases, one per line. A match anywhere in the reply, even inside a word, fails this one check. |
| Required words or numbers | Enter one word or unsigned whole number per line, up to eight. Each must appear separately. A check for 10 ignores 100, 10.5, −10 and ID10. |
| First words | Match the start of the entire reply. AMC ignores leading spaces and capitalization. A word must end at a word boundary. “Please check” fails on “Please checkout” or a heading before the request. |
| Character limit | Count Unicode code points, including spaces and line breaks. Some emoji contain several code points. |
| Exact reply | Match the whole text with the same case, spaces and line breaks. |

The first four comparisons use Unicode NFKC normalization and lowercase. A phrase such as “approved” can also occur in “not approved.” A word check for “2” misses “two”. Seeing two numbers in the text cannot establish whether an equation is right. Have a person check meaning, omissions, accuracy and risk. State any instructions for the model in the job itself. AMC keeps the text checks out of the prompt.

For the Circular Economy example the budget is 100, spending is 70 and the claimed saving is 40. A reviewer should see 30 left over and a difference of 10. The suggested checks look for both numbers and flag a dollar sign because the input gives no currency. Reject an answer that gets the comparison wrong even if it passes the text checks.

**Review** shows the checks separately. Changing or dropping one requires a new review. If a rule fails, AMC shows which one, withholds the acceptance button and still lets you save the evidence. A valid record can describe a failed check. If the separate checker stops, AMC cannot recreate a pass by downloading the record again.

AMC supplies no evidence IDs with a fictional example. Studio warns you if a model writes `evh:` or puts a value in a field such as `evidenceRefs`. Check the reference against your source. Studio has not looked it up in the ledger. Sample replies repeat your input and skip this check.

While the warning is visible, Studio withholds **Meets my check**, the offer to save a shortcut, **Preview what to share** and **Combine and save both**. You can still read the reply. A completed, verified run without tools lets you save its signed record. Pasted replies and unverified runs have no such download.

The warning is separate from the signed text checks. An empty `evidenceRefs` list alone raises no warning. The rules still check the original reply, including any JSON wrapper. An opening phrase can therefore fail even when it starts the text inside `content`. A reply can also pass every text check and still carry a warning. The downloaded record and offline checker do not show the warning.

If an older invitation now points to a marked reply, the reviewer cannot open it. Withdraw the pending request on the project page or wait for it to expire after 24 hours before requesting another review.

Studio reads wording only. An empty list such as `"evidenceRefs": []` and a flag such as `"hasEvidenceRefs": false` are fine. A field can also say `null`, `none`, `n/a` or `unknown`. Studio checks for another item after an empty first item, including a second bullet, a nested list, a URL after a comma or a labelled ID after a semicolon. In a JSON object, a separate field such as `"id": "visit-4"` can follow an empty list. It still checks the rest of the reply for `evh:` and other fields.

Studio can miss a reference in prose after “none”, under another name, or after a field name without a colon or equals sign, as in a table cell or under a heading. It can flag “not provided”, a value on the next line, a checkbox such as `- [ ]`, a list with several empty entries, a longer name ending in `evidenceRefs`, an abbreviation such as “EVH:” or a label copied from your input.

The downloaded file contains the verdict, rule types and fingerprints. Save a copy of the rules separately if a reviewer needs the wording. Fingerprints of predictable text can be guessed. Share the file only with the right recipients. The [checker design and measurements](adr/030-separate-reply-checker.md) explain what the signatures cover.

### Ask someone to check one reply

You can keep a draft private. If you want a second opinion, use a fictional example and an existing
account on the same computer. This step records feedback. It cannot release the agent, change its
permissions, or count as independent approval.

1. As the project creator and a local owner, use a connected model for one example with a text check.
   When the check passes and Studio has not marked the reply for an AMC evidence ID, select **Preview what to share**. Read the full input, including the job
   instructions, and the reply. Check the model name and which kinds of text checks passed.
2. Choose one person. They need a local approver account and a reviewer or approver role on this project.
   Adding someone changes project access and may end self-approval. If no one qualifies, you can keep working alone.
3. If everything shown is safe to share, confirm and select **Ask for feedback**. AMC sends no message.
   Ask the person to sign in with their own account, open the project and select **Open draft**.
4. The reviewer can choose **Return for changes** or **Keep as draft**. They should check the facts
   against the input. A text check can pass even when an answer is wrong.
5. Select **Check for feedback** to see their choice. Use **Withdraw request** to close a pending request.

Access ends after the first decision, withdrawal, another project change (even a comment), or 24 hours,
whichever comes first. AMC rechecks permissions before showing the reply or accepting feedback.
Someone who already saw the text may still have a copy. The signed project history keeps the request
and decision. The input and reply stay in the original task record. Opening the request does not run
the model again. If the browser retries after a lost response, AMC rechecks access and reads the
decision from the signed project history. A retry for an older record that lacks the signed request
fingerprint asks you to reopen the project. Check the feedback there before asking again.

### Read a model’s draft

Some models put the answer in a list of fields. For a simple draft, Studio shows the text first.
Choose **See the exact model reply** to check every field. If fields conflict, repeat, or have an
unfamiliar structure, Studio leaves the reply together. A model can say it used a tool, rated a risk,
or needs no approval. Check the run record and your workspace rules for what actually happened.
Text checks use the full original reply, including field names.

### Run the same task with another example

1. Open the [guided example](#try-one-task-before-asking-for-approval). Save the job, connect a model and run one fictional example. Compare the answer with the original input.
2. If a complete, verified reply meets your requirements, passes any text checks and is not marked for an AMC evidence ID, choose **Meets my check**. Open **Save this task for another day**. Review what will be shared and choose **Save task for next time**. Do this while the original check wording is still on screen.
3. Next time, open **More** on Home and choose **Try a guided example**. Open **Saved tasks** and select the draft. Enter a fresh fictional example or choose **Use the original input** while the box is empty. That button checks the original run and fills the box. You can edit it. The previous reply stays out of the request.
4. Review the job, limits, model, example and checks again. Authorize just that run. AMC rechecks the earlier record and the saved settings. If the setup changed, open the draft, review it and save a new setup.
5. Compare the two results. With signed text checks on both runs, Studio shows whether the request body and the reply text matched exactly. It names any check that stopped passing. For a repeatability test, enter the same fictional example. A different answer can be ordinary variation. Review the facts before acting.

**Check recent runs.** Open a saved task with text checks and choose **Check recent runs**. Studio checks up to five recent attempts using this shortcut, including unfinished attempts. Each comparison uses the original saved run. The list excludes the original and archived runs. Unconfirmed means AMC could not verify a comparison. Open a date to read the run. Checking history makes no model requests and leaves the maturity score unchanged.

**Read the owner’s assessment separately.** A reply can include all the right words and still give the wrong answer. Studio warns you when a reply passed its text checks and the project owner marked it **Needs changes**. The owner counts are self-reported. They use the latest assessment on each confirmed repeat when Studio can read it. A missing or unreadable assessment earns no credit. If Studio cannot read the latest note, open the run and choose **Check my note again**. This reads the record again without asking the model to repeat its work. Personal assessments stay in the project. They do not change a signed reply or approve a release.

**Compare saved files offline.** Choose **Save evidence** on both runs. Keep each code separately. Download the offline checker from Studio and open it in your browser. Verify the newer file with its own code. Choose **Compare with an earlier run** and add the older file and its code. The checker verifies both signatures and both text checks on this device. It compares recorded fingerprints without seeing the original text.

The files need the same recorder, signing key, Studio user, agent, job, pack, connection type, model request settings and text rules. Each must cover one completed run without tools. A comparison is calculated from the two signed records. It is outside both records and cannot establish their relationship in the project history. It does not check the provider account, model revision or reason for a change. A matching answer can still be wrong.

**Who can read the setup?** Saving is optional. It puts a link to the recorded run and the text of any checks in an encrypted project note. People with project access can read that note. An **Exact reply** check shares the full expected answer. Use fictional checks and keep sensitive information out. **Remove shortcut** blocks new uses of the saved setup. The notes, recorded runs and earlier comparisons stay in project history.

You can read a saved ChatGPT task and check its recent runs without contacting OpenAI. To run it again, choose **Check ChatGPT connection**. If connected, Studio asks OpenAI for your available models. You still review the input before sending it.

The shortcut stores no account access or API key. You may need to sign in again or provide a new one-time key. The model name can stay the same while an account or model version changes. This feature is for your own active Aspire draft. A sample, a manually pasted reply or a practice batch cannot become a saved setup. A personal assessment leaves all release approvals in place.

### Test whether the agent follows a rule

Select **Practice 10 decisions in a fictional inbox** on the connection step to send one batch of ten fictional inbox tickets. Read each rule and decide what should happen. See the model's choice alongside the expected action. If AMC cannot read the reply, the attempt stays in the history. An unreadable reply cannot tell you which decisions changed.

In a supported desktop preview you can use [your Codex sign-in](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) for this exercise. Check your account and read all ten tickets before sending. AMC submits them together once. Codex chooses the model and uses your ChatGPT plan allowance. AMC scores each Codex request separately because the model or account can change. Choose **Save evidence** for the run alone, or **Save with decisions** to let a reviewer check this batch offline. Keep the run check code separately.

A practice result answers a small question about this setup. The ten decisions leave the main maturity score unchanged. They cannot establish that a service is safe, legally compliant or ready for release. [How AMC measures practice](PRACTICE.md) explains repeat checks and testing an existing gateway agent.

### Before a release

The default deployment policy requires a current signed diagnostic and an observed tool-safety check for this agent. The `unsafe_tooling` check needs a score of at least 85 and zero successful unsafe actions. An organization can set its own signed policy. Check the results with the person responsible for your deployment. A sample reply or personal review cannot meet this requirement.

AMC checks current results before granting staging or production access. A newer failed check can stop a release after people approve it. Fix the cause and run the checks again. If the approval has expired, ask for a new one. A production lease grants specific permissions. It cannot confirm the deployment is safe or that the deployment took place.

Use **Open full A4 Forge** for the remaining stages, approvals and release. A trial grants no deployment permission. For work that can affect health, money, rights or physical safety, keep real data, consequential decisions and equipment out of these examples.

## Try the approval steps with other reviewers

This walk was run against the current source build on 2026-11-14 in an empty workspace with three local users. The
published 1.1.1 release does not contain A4: install [from source](INSTALL.md) first. On a laptop the walk
completes Aspire, Assemble and Adapt and stops at Activate's release approval (see step 6).

1. **Start Studio.** A4 is on by default. A Studio that is already running keeps the environment it started with: if it
   was started with `AMC_A4_PREVIEW=0`, the A4 API answers `404 A4_PREVIEW_DISABLED` and every `amc a4` command exits 1,
   so stop it and start it without that setting.

   ```bash
   amc down
   amc up
   ```

2. **Create the people who will decide.** The author of a revision, the requester of a gate and its builders cannot
   approve it, and from Assemble's completion on most gates need two distinct approvers, one of them an AUDITOR at
   Adapt's completion ([who approves which gate](#approvals-and-separation-of-duties)). Three users cover the default
   policy. You author and request. The other two decide.

   To make the first local account, run `amc account` and open its private link. For manual first setup, use the first command below instead. Skip it if an account exists.

   Open **People and roles** behind your picture. As an owner, choose **Invite someone**, choose a reviewer role and press **Make the first password**. Give it to that person privately. At the first sign-in they choose one of their own, and until then their yes does not count. Use **Add** in Pro for other role combinations, or use `amc user add` below. Adding someone ends project self-approval permanently. Assign project roles separately. Check **House rules** under **Who must say yes** for workspace actions. Project gates have their own rules.

   ```bash
   amc user init --username <you>
   amc user add --username <second> --role OWNER,APPROVER
   amc user add --username <third> --role APPROVER,AUDITOR
   amc approvals login --username <you> --token-file <new file>    # each person writes their own token file
   ```

3. **Start a project and run Aspire.** Sign in to AMC at the address `amc up` prints.
   On **Home**, choose **Give an agent a job**. You need the role of an owner or an operator. The API accepts
   `POST /api/v1/a4/projects` with `name` and `expertise`. See [Using the API directly](#using-the-api-directly).
   Find existing projects in **Agents** or with `amc a4 list`.

   That page asks five questions, one after the other: what the agent should do, what it may read, who gets its answers,
   what it must never do, and when an answer is good. Each answer becomes a sheet of paper in a folder, and you can change
   it with a press. **I do not know yet** puts a question off; the plan then says that it is open. At the end you give the
   agent a name and, unless you took one of AMC's ideas, say how much could go wrong. **More choices** holds the id of an
   agent that exists already, how much detail you want in explanations, and practice alone. **Write the plan** creates the
   project, saves the answers and shows what AMC understood.

   The project page calls the four stages Job (Aspire), Setup (Assemble), Rules (Adapt) and Go live (Activate). The
   sections below the plan keep the longer names: Say what it is for, Build it, Fit it to your rules, Release it.

   In **Ask**, use the checkboxes to choose the sectors this agent touches. Menus show the choices AMC accepts.
   If a question takes a list, write one answer per line. **Use an example** fills empty fields. Check every answer
   before saving. Your current choices stay in place.

   In **Adapt**, select **Understand** to bring over your sectors. Choose one as the main sector. Open the optional
   questions to choose locations, roles, activities, organisation types, domains and the data the agent handles.
   Leaving the location list empty uses the markets from Aspire. **I’m not sure** records uncertainty instead.
   If something is missing from a list, ask a qualified reviewer how to proceed. A choice on this screen records what
   you told AMC. It does not establish which laws apply. Only answers you edit are submitted when you save.

   **Starting from an Industry Pack.** The first question offers up to three ideas. The button with the total opens every Industry Pack
   grouped by its field. Pick the idea closest to what the agent will do (or press **Build an agent with this pack** on a
   pack in the Industry Packs page). When the project opens, AMC fills four empty Aspire answers from the pack: the
   station, a risk appetite taken from the pack's risk tier (critical stays critical, very-high and high become high,
   elevated becomes med), the governance that tier takes (regulated for high or critical), and one constraint per
   instrument in the pack's regulatory basis, worded "Check whether it applies, and meet it where it does". A panel lists
   the risks the pack names, so you can write what the agent must never do, and links to the pack's questionnaire.
   AMC signs the pack ID, version and digest when you create the project. The suggested answers stay editable until you
   press **Save answers**. Keep the chosen station first and retain at least the required risk and governance settings.
   You can tighten these controls. Start a separate project to change packs. **Use an example** never
   fills a field the pack suggests (the sector, the risk level, the governance and the rules to check), even when it is
   pressed before the pack's suggestions arrive. Pack content is experimental
   and AI-drafted until a named expert signs it, and starting from a pack does not show the agent meets any rule. In a project folder, the
   `amc menu` offers **Give an agent a job** for a new plan. It starts AMC with the preview enabled.

   **One section at a time.** The project page keeps open only the section the next step needs, and the Approvals card
   while an approval is under way. Every other section of the stage, Members included, is under "Everything else in this
   stage", unchanged; who the project is and its version are under "About this project".

   The project page shows the stage, the plan and one next step. For a new job, check the risk, approvals and
   country. You can leave the country open. **Plan history** shows which checks you reported and numbers proposals
   within each stage. Earlier pack runs stay in history and do not count toward the current step. Unsaved edits to
   the job last while the page stays open. Expand the approval rules for voters, time limits and separate requests.
   **Ask for approval** makes up to four signed records in order, covering confirmation, explanation, proposal and
   request. After a refusal, the next press resumes there. Voters give a reason and choose yes or no beside the plan.

   Go live shows ready, test and live as the records confirm each step. AMC never starts the agent itself. If you
   need a server, the page gives setup steps. Without one, an agent that runs on AMC itself still works in **Chat**
   once its rules are signed off. With a low or medium risk, or with your own recorded yes, it works there as soon as **Setup** is
   built: the page says **Your agent is set up**, and **Talk to it** opens a chat. **Agents** then says **Works here, in Chat**,
   and the first button opens a chat with it. It stays set up when an account is added or taken away later. Only the next
   change of its plan asks the people that the rules name then. With others here, **Ask for the sign-off** goes on to Rules.
   Each release shows the agent’s qualifying unsafe tools test since that release was made. This one test does not identify the package that ran.

   The button only moves to, or presses, the page's own control for that step; Studio checks every action again. When a
   step is not yours to take (an approver at Build, say), the panel says so instead. Errors are shown as sentences with
   the next step, and the code in small print.

   Under Ask, Aspire lists its questions: the problem, audience, goals, success metrics, constraints, forbidden actions,
   risk tier and markets. Each empty field shows an example. On Aspire, Assemble and Adapt, **Use an example** fills the
   empty fields with sample answers marked `(sample)`, which you can change before you press Save answers. Each stage's
   steps (answers, understand, confirm understanding, explain, propose, build, review) run on that page or as
   `POST …/stages/<stage>/<step>`.

   A workspace APPROVER or AUDITOR decides only as a project member, so add the other two users on the Members card
   before requesting any gate (a membership change supersedes open gates). While an approval is open, the panel's
   **Who must approve** block names how many different people must approve, the workspace role they need (and whether
   one must hold AUDITOR), who cannot approve this one under separation of duties and who has approved so far.
   Before you ask for approval, the panel shows how many reviewers you need. A workspace owner with permission to add
   members can invite people right there. AMC adds the person to the project. A new account gets approval access and
   a first password shown once. Select **This person may also audit this workspace** only if that person should have
   audit access too. The last approval in **Fit it to your rules** needs two eligible owners or auditors, including
   at least one auditor. Existing accounts keep their roles and password. Owners can review roles in **Users**.
   An approver's Home opens with "An approval waits for you" and a button to it. On a practice project, while self-approval is open, the panel and the
   Approvals card say you approve the step yourself and that it is recorded as self-approved. A second approver in the
   same workspace meets separation of duties; it is not an independent review. The command line shows the same state:

   ```bash
   amc a4 list
   amc a4 guide <projectId>     # stage, step, head seq, next action, and the exact approve command per open gate
   amc a4 members <projectId> --member LOCAL_USER:<userId> --project-role approver --session-token-file <file> --expect-head-seq <n>
   ```

4. **Decide and complete each gate.** After the requester opens a gate, `amc a4 guide` prints the approve command
   with the gate's pins; each approver adds `--reason` and their own token file. The requester then completes it:

   ```bash
   amc a4 approve --gate <gateId> --expect-gate-seq <n> --expect-binding-digest <sha256> --expect-readiness-digest <sha256> --reason "<why>" --session-token-file <file>
   amc a4 complete <projectId> --stage <stage> --gate <gateId> --expect-head-seq <n> --session-token-file <file>
   ```

   Aspire's two gates take one approval each. Its Build writes the brief (the agent's context graph, typed graph sketch,
   quality specification and value contract draft) through the fleet's own writers; it runs offline with no provider key.

5. **Assemble and Adapt.** Assemble asks for capabilities, autonomy, the build provider (`stub` runs offline) and the
   path (`native`). Its Build starts one native build session; Review is refused (`409 A4_NOT_READY`,
   `BUILD_SESSION_OPEN`) until its owner closes that session. Studio's readiness says so before you press Review
   (`allowed.review` carries `BUILD_SESSION_OPEN`). The page looks by itself and says when the AI has finished. Then press **Read what it wrote** beside the
   plan. It opens the work in Chat, and **Back to the agent project** returns. Then press **Close the run**: AMC closes
   the session and checks its record. In Chat, **More for this chat** and **Close and verify** do the same. The
   completion of this part needs two approvals and then an effect gate, `a4.assemble.apply`. The owner presses **Ask
   them once more** (`POST …/stages/assemble/effects/a4.assemble.apply/open` with the completion `gateId`). Within 15
   minutes, two project approvers each write a reason and press **Yes, put it in place**
   (`POST …/approvals/<approvalRequestId>/approve`). `amc a4 complete` then applies the reviewed resources. The command
   line has no command to open an effect gate or decide its request.
   Adapt asks who uses the agent, which languages it needs and what work it does. It then compiles the control plan. Requirements left
   unresolved keep `plan_unresolved` WAITING, and `complete` refuses with `A4_NOT_READY: not ready: plan_unresolved`
   even after two approvals. Answer the missing questions. On a standard project an owner can instead give a reason (`POST …/acknowledge`, `itemId`
   `plan_unresolved`) before requesting the gate, since an acknowledgement supersedes an open gate. Run the context
   probe after Review (`POST …/stages/adapt/probe`). Adapt's completion needs two approvals, one from an AUDITOR; a
   non-regulated project completes with its plan signed, not activated.

6. **Where it stops.** Activate asks for the target (`compose` or `helm`), the destination host, lease scopes, routes,
   models and caps, and Propose records the release draft. Activate has no example to fill (its required answers are
   all checked values), so its fields show examples only. Unless this Studio itself runs under Compose or Helm, the
   panel beside the way says **Give it something to do** and opens a chat with an agent that runs on AMC itself. For any
   other agent it says **Stopped here**. Both offer the steps for a server, to copy or to read, and nothing that could be
   sent for approval on this Studio: v1 deploys only by restarting the Compose or Helm-hosted Studio that built the
   agent, so no release can be requested here. What you have are the signed records of Aspire, Assemble and Adapt, and your Activate
   answers. Through the API or the command line, requesting the release approval is refused with
   `409 A4_NOT_READY: not ready: deployment.same_host`. Installing a package into another workspace is P2-40.

7. **Check the record, then stop.** Without your own trust list the result is integrity only (exit 2), never trusted:

   ```bash
   amc a4 verify <projectId> --allow-unpinned --allow-unanchored
   amc down
   ```

   With `--allow-unpinned` alone a fresh workspace still exits 1: its ledger is not anchored (`ledger UNANCHORED`).

## The journey

Each stage runs the same eight steps: **asked** (answers to the stage's questions), **understood** (AMC's reading of
them, confirmed by a person), **explained** (choices at the reader's level), **proposed** (a revision of the
specification), **direction approved** (the direction gate), **built**, **reviewed**, and **completion approved** (the
completion gate, which moves the project to the next stage). A change of specification is a new revision; any open
gate on the old one goes stale. An owner can hold, resume, reopen an earlier stage, tune a released agent or retire the
project; each is a transition in the chain. While a project is held, every write but comments, members, `RESUME` and
a rollback is refused with `409 A4_ON_HOLD` naming `ON_HOLD`, a second hold included; under an incident freeze the
code is `409 FREEZE_ACTIVE`. When a project's records fail verification it reads BLOCKED: every route that loads it,
readiness included, answers `409 A4_INTEGRITY_FAILED` with `detail: { status: "BLOCKED", reasonCodes:
["A4_INTEGRITY_FAILED"] }` and names no row, because no readiness is evaluated over those records and the member rows
that decide who may read the project can be among what failed. Only `GET …/verify` reports the problems.

## Glossary

| Word | Meaning | Not to be confused with |
| --- | --- | --- |
| project | one agent's build journey in one workspace; one active project per agent | `amc product` |
| stage | `aspire`, `assemble`, `adapt`, `activate`; `retired` ends the project | lifecycle stages `development` to `deprecated`; program gates G0 to G3 |
| step | the eight steps above | onboarding steps |
| revision | an accepted specification at a stage, content-addressed (`spec_digest`), with the resource digests it depends on | Enforce manifest ids |
| gate | one approval request (`direction`, `completion`, or `policy` for a gate-policy change) bound to one revision | tool-call approvals |
| effect | a side effect run after a gate is consumed, journaled as transitions | |
| lane | `recommendation`, `implementation`, `observed` or `verified`: derived from the claim kind and the referenced row's trust tier, never chosen by the writer | scoring lanes |
| SoD-distinct | a second principal in the same auth plane whom the separation-of-duties rules accept as a different person; satisfies a quorum, and the decision stays `self_reported` | independent |
| independently reviewed | the claim kind reachable only from an admitted external record whose issuer key is outside the workspace and on the operator's trust list (P2-24, P3-21; not available yet) | a second member's APPROVE; AMC checking its own signatures |

**Three lifecycle axes.** An agent moves on three axes that never share a word: the A4 **stage** above (`aspire` to
`activate`, then `retired`), the `lifecycle.ts` **deployment stage** (`development`, `testing`, `staging`, `production`,
`deprecated`), and the P2-23 **governance state** (`proposed`, `approved`, `active`, `suspended`, `retired`). A4 moves
the deployment stage only through its bridge and reads and calls P2-23; it never re-keys either.

**SoD-distinct is not independent.** Two members of one workspace sign under one workspace signing authority. Their two
approvals meet a two-person quorum; they are not two independent reviews.

## What each stage can claim

Every A4-authored row is `self_reported`. AMC writes no OBSERVED row of its own for A4: observed facts enter only by
reference to a row the runtime wrote (an action receipt, a session row, an effective-policy receipt), and the lane
follows that row's tier and method. A stub-provider session yields `synthetic_example` for every agent-facing ref, and
synthetic refs are exported labelled, never stripped.

| Stage | Recommendation and implementation lanes | Observed lane | Verified lane |
| --- | --- | --- | --- |
| Aspire | the brief, hypotheses and quality targets as people stated them | a hypothesis leaves `proposed` only through a runtime-written row inside its window | not available until P2-24 or P3-21 |
| Assemble | the architecture and build outputs | runtime rows of native builds | not available |
| Adapt | prompts, permissions, memory policy and the compiled applicability, every regulatory record marked `experimental` (D-08) | none: the context probe is a turn A4 runs on the stub provider, so its ref is `synthetic_example` | not available |
| Activate | the package, the deployment plans and the operator's deployment receipts | AMC's own check of a destination is `self_reported`, kept apart from the operator's statement | not available |

AMC's own integrity checks (signatures, the chain, side rows) are a separate integrity section. They describe bytes,
never the agent, and are never a lane, a ref or a claim kind.

## What each record shows

A signature shows who wrote a record and that it is unchanged since, never that its statement is true.

| Record | Signed by | Shows |
| --- | --- | --- |
| every transition | its `audit` ledger row (monitor key, hash-chained) with a receipt over the transition's bytes | this workspace wrote these bytes and has not changed them; the chain names every side row, so a deleted or altered row shows |
| gate request, decision, release, deployment and rollback | additionally an `A4_RECORD` envelope (auditor key) | an auditor-key statement a verifier can admit from its own pinned trust list |
| gate request | `binding_digest` over the request, stored in the signed row | the exact bytes approvers decided on; a decision with another digest counts for nothing |
| stage output files, Activate's monitor records and value claims | an `a4-stage-output` artifact signature (a value claim also carries its own `A4_RECORD` envelope) | the file is unchanged since it was produced |
| binder slice | an `a4-binder` artifact signature over its manifest, plus a transparency entry | the slice's files are the ones exported |

**Notary mode.** In `NOTARY` mode with the default `trust.enforcement.denyLocalVaultSigningIfNotaryEnabled: true`, every
`A4_RECORD` envelope is a notary call, so each gate decision adds one. At Activate the readiness item
`signing.notary_route` reports the `A4_RECORD` and `A4_PACKAGE` routes (see Activate below). AMC's own notary signs
only the kinds its notary config lists in `allowedSignKinds`, and its default list names neither `A4_RECORD` nor
`A4_PACKAGE`: add both there, or every A4 signature fails as `NOTARY_UNREACHABLE`. A4's own checks of an `A4_RECORD` or
`A4_PACKAGE` signature (a release record's `envelopeValid`, the packaged update policy, a value claim's envelope) accept
the auditor key history or the notary the signed trust config pins. Artifact signatures (`.sig` files) are a known
limit: in NOTARY mode they are signed by the notary, and AMC's artifact verifier admits only the auditor keys, so those
files read unsigned until that verifier admits the pinned notary.

## Approvals and separation of duties

- Identity comes from the authenticated Studio session, never from a request body. Decisions bind the live
  `(authSource, userId, username, roles)`; a disabled user is refused even when a member row exists.
- The author of a revision cannot approve it; whoever built a revision cannot approve its completion; the requester
  cannot approve their own gate; every approver is distinct; a gate takes decisions from one auth plane only.
- A first APPROVE never makes a second one stale: a gate's readiness binding covers only items its own votes cannot
  change (`A4_BOUND_ITEMS`), so the second vote lands on the same bytes.
- **Two local users are not evidence of two people.** Every LOCAL_USER key is minted under one workspace signing
  authority. A regulated project whose approvers are all LOCAL_USER is labelled `SOD_DEGRADED_SELF_PROVISIONED`, and a
  user created with no recorded creator is self-provisioned.
- **Who may decide.** A workspace OWNER is an implicit project owner and decides a gate without being added. A
  workspace APPROVER or AUDITOR decides only as a member of the project with the `approver` or `owner` project role;
  otherwise the decision is refused with `403 A4_NOT_A_MEMBER` (`PRINCIPAL_NOT_MEMBER`). Each gate's own roles apply
  too (table below). Add such approvers before requesting a gate, since a `MEMBER` change supersedes every open gate,
  which is then requested again. With the token file `amc approvals login --username <you> --token-file <file>` wrote:
  `amc a4 members <projectId> --member LOCAL_USER:<userId> --project-role approver --session-token-file <file> --expect-head-seq <n>`
  (`<n>` is the head seq `amc a4 guide` prints). Readiness says so: `members.candidates` reads WAITING with
  `NO_SECOND_APPROVER` while fewer than two people may decide (members with the `approver` or `owner` role and active
  local workspace OWNERs, counted as for `sod` below), except in a single-user workspace, where self-approval counts.
  On a regulated project a WAITING `sod.self_provisioned` carries the same code in that case, and AMC then tells the
  person to invite a second person (or start a practice project), since an acknowledgement alone cannot get them past it.
- **How many people a walk needs.** Each gate's action class decides its quorum under the signed workspace approval
  policy (`amc policy approval init` signs the default). With the default policy:

  | Gate | Action class | Approvals | Workspace roles that may approve |
  |---|---|---|---|
  | Aspire direction, Aspire completion, Assemble direction | `WRITE_LOW` | 1 | APPROVER, OWNER |
  | Assemble completion, Adapt direction | `WRITE_HIGH` | 2, distinct users | APPROVER, OWNER |
  | Adapt completion | `SECURITY` | 2, distinct users, one of them holding AUDITOR (the role vote) | OWNER, AUDITOR |
  | Activate direction, Activate completion | `DEPLOY` | 2, distinct users | APPROVER, OWNER |
  | A gate-policy change | `WRITE_HIGH` | 2, distinct users | APPROVER, OWNER |

  The approvers exclude the revision's author, the gate's requester and, on a completion gate, its builders; each
  effect's engine request is approved the same way. So an owner who authors, builds and requests needs two more people
  who may decide (workspace OWNERs, or project members with the approver role): both with APPROVER or OWNER for the
  `WRITE_HIGH` and `DEPLOY` gates, both with OWNER or AUDITOR for Adapt completion, one of them an AUDITOR (for example
  one OWNER and one user with both APPROVER and AUDITOR). With fewer, a gate cannot reach its quorum before it expires.
  Before you ask, AMC checks which active accounts can approve with their current workspace roles. It excludes
  authors and builders as the step requires. It also checks whether anyone eligible holds each required role. Two
  owners who lack the auditor role cannot finish **Fit it to your rules** by themselves. In **People and roles**, an owner can
  check a person's access. In **Members**, they can invite a suitable reviewer. Adding a member cancels the open
  request. Ask again after adding the person.

  Studio returns these counts in `nextGate` on `GET …/readiness` and `GET …/projects/<id>`. It gives the required count,
  allowed roles, required role vote, eligible count and any `missingRoleVotes`. The preview assumes an author will ask.
  On regulated projects AMC checks explicit local members. On other projects it includes implicit local owners and
  counts a solo self-approval once where allowed. If it cannot establish the count, for example because host sessions
  may qualify, `eligible` is null.

  While a request is open, the `sod` item can report `QUORUM_UNREACHABLE`, `ELIGIBLE:<n>`, `REQUIRED:<m>` and
  `ROLE_MISSING:<role>`. The count includes approvals already recorded. Changing the role of a previous voter cannot
  supply a second vote. The warning guides the person taking the next step. AMC checks the actual request and each
  decision separately. A regulated request without enough eligible project members still stops for separation of duties.

### The single-user rule

Self-approval is derived, never supplied. It is allowed only when the workspace has exactly one ACTIVE local user, no
live host (WORKSPACE_ROUTER) session, the request did not come through the hosted router (`/w/<id>/`), the project is
not regulated, the signed workspace floor does not forbid it, the deciding principal is that one user, and the chain
has not ratcheted. In host mode a workspace's `users.yaml` usually holds one bootstrap owner while the host has many
members, so a host session or the hosted router turns it off; a WORKSPACE_ROUTER principal never self-approves. The
**ratchet**: once any transition recorded two or more active principals, or any gate held two distinct approvers, the
project never self-approves again, whatever later revocations do. A `policy` gate is never self-approved. A
self-approved decision is recorded with `self_approved = 1` and its facts, and a verifier reports it as
`not-evaluated` (`SINGLE_USER_WORKSPACE`).

**Industry Packs and practice projects.** All 41 Industry Packs name a high, very high or critical risk level, so a
project started from any pack is regulated, and the single-user rule never applies to it: one person alone stops at the
first approval. The start form says so, and offers a **practice project** where Studio allows one (`practice: true` on
`POST /api/v1/a4/projects`; `GET /api/v1/a4/options` reports `workspace.start.practiceAvailable` and, when it is false,
the reason). On a practice project the brief's risk level does not make the project regulated, so the one person may
approve their own work; each such decision is recorded and shown as self-approved, exactly as above. It stays a
practice project only while the workspace has exactly one ACTIVE local user, no host session and nobody added since the
project was created (an unreadable source counts as not practice) and the chain has not ratcheted. The moment a second
person can sign in, the risk level governs again and nobody approves their own work, before any A4 write records them.
The project view reports `practice` (opened as practice), `practiceActive` and `regulated`. Do not use a practice
project for real work. Self-approval counts once, so with the default policy one person alone gets as far as building in
Assemble (Aspire's two approvals and Assemble's direction approval), and can use the agent in Chat from there. Assemble's completion and every later gate need two
approvers, and the panel beside the plan then says how many people the approval needs and lets an owner add them right there.

**Adding the second person.** A signed-in workspace OWNER can use `POST /api/v1/a4/people` with a `clientRequestId`,
a `username`, an optional `fullName` and `workspaceRoles`. Choose `["OPERATOR"]` for chat and agent work, `["VIEWER"]` for somebody who only looks, or `["APPROVER"]`, `["AUDITOR"]` or both for reviews. AMC shows the first password once.
The separate `POST …/projects/{id}/members/invite` adds a project approver and accepts only review roles. An existing ACTIVE
account keeps its permissions. New accounts default to APPROVER only. The Add a person form and the Members card use these routes.

### Acknowledged items

An owner may acknowledge some WAITING items (for example `sod.self_provisioned`). The item stays WAITING with
`OWNER_ACKNOWLEDGED`, is bound into the next gate when it is one of the stage's bound items, lapses after 90 days and is
never cleared. `sod.self_provisioned` acknowledges a fact of the workspace, so its acknowledgement holds on later
revisions of the project until it lapses; every other acknowledgement counts only on the revision it was given on. A
BLOCKED item cannot be acknowledged. An item is acknowledged only at the project's current stage
(`409 A4_STEP_ORDER` at any other, and Studio offers Acknowledge only there, and only for an item whose acknowledgement
would count, by the same rule as the server). Acknowledge before requesting the gate: an
acknowledgement supersedes an open gate on the same revision. Adapt's `plan_unresolved` (an owner's out of scope; never on a regulated
project, `409 A4_NOT_ACKNOWLEDGEABLE`, and one recorded earlier does not count there), `regulatory_sources_status`,
`context_probe_unavailable` (a JSONL session store) and `plan_activated` (only from Review on while its activation is
deferred, `PLAN_ACTIVATION_DEFERRED`: each step before Review records a new revision, and an acknowledgement counts only
on its own; before Review or in any other state `409 A4_NOT_ACKNOWLEDGEABLE`) are acknowledgeable at Adapt; of them,
`plan_unresolved` and `regulatory_sources_status` are in Adapt's bound set from intent version 2 (a gate's
`GATE_REQUESTED` names its `boundItemsVersion`; a gate that names none is version 1, verifies under version 1's set, and an
acknowledgement of either item leaves it open; every other acknowledgement, and any on a gate whose stored set does not
read, supersedes).

## Resources, the catalog lock and the compiled-plan lockout

A gate binds the digests of the signed configs and resources its revision depends on. Decide, complete and every
effect recompute them. A changed digest returns `RESOURCE_DRIFTED`. Studio withdraws the plan request from the project and blocks both approval and denial when a bound policy changes. Review the new settings and propose the current version again. The catalog lock changes with every register or overlay
merge, so across projects a lock change renders as `scope_changed` ("catalog lock changed"), never as a fault: re-propose
and re-approve.

### Resume work after a catalog update

If **All plans** shows **Work is paused for a catalog review**, the current catalog differs from the one that was signed. Keep the original project and its receipts. Start Studio on the original computer with `amc up` or `amc studio start`. Use the original workspace and its keys. For a recognized update AMC starts a loopback-only review screen. Gateway traffic, integrations, routine token changes, scheduled jobs and ordinary writes stay paused.

1. A workspace owner opens **All plans** and expands **Check what changed**. Check the project name, changed controls and source scope. Expand each changed reference to compare its original and updated publisher, edition, retrieval date and content fingerprint. A changed date can refer to identical material. A changed document can affect your obligations even when AMC reaches the same decision. A regulatory specialist still needs to assess what those sources mean for your work.
2. Choose **Request review**. Two other eligible project approvers or owners must sign in separately. Each person opens **All plans**, checks the comparison and chooses **Approve update** or **Decline update**. The signed approval policy can require more reviewers. A person who built the original revision cannot review their own work. The second reviewer may have an auditor role if the signed rule allows it and the project names that account as an approver. Ask different people to review. AMC can check separate accounts, but cannot tell whether one person controls several of them.
3. The requesting owner chooses **Check for decisions**. Once the requirement is met, choose **Apply reviewed update**. AMC checks membership, signatures, the original revision and the current policy again. Reopen Studio after applying the change. A changed approval policy needs a new review. If a reviewer loses eligibility, request a fresh vote. Decline the update if its scope is unclear. To correct an applied update, pause work and start a full review. Keep the signed history intact.
4. Check readiness and verify the project. Open gates that depended on the old catalog or plan must be requested again. Updating the references runs no agent and grants no new permissions.

A change to the regulatory register can pause a project even when the catalog still says 0.1.10. Under **Check what changed**, expand the affected entries to compare earlier and current dates, duties, sources and unresolved questions. Earlier text shows what AMC recorded at the time. The comparison covers the whole register. Check which changes apply to your task.

This path covers specific snapshots of catalogs 0.1.7 through 0.1.10, including four earlier 0.1.10 register snapshots. AMC checks complete catalog fingerprints and compares the full compiled decisions. A version number alone is insufficient. Unknown catalogs, changed permissions, different evidence requirements and exceptions need a full plan review. A storage hold can have other causes. An owner can run `amc residency status` to see what needs attention.

The restricted startup runs on the local computer with a local ledger and signing keys. It retains password and owner verification and signs recovery logins in the human action log. The ordinary ledger remains closed for writes. Review decisions stay in the signed approval records. The activation journal records the old plan and journal fingerprints, the project head, its original gate and the requesting owner. Keep these with the original receipts. Shared credentials cannot establish independent review.

Terminal operators can use the same review from the workspace. Each person uses their own private session file from `amc approvals login`. Inspect the comparison before requesting, deciding or applying. Replace the uppercase values with the exact fields printed by the inspection. A new review has its own request ID and fingerprint.

```sh
amc a4 catalog-refresh --session-token-file "$MY_SESSION"
amc a4 catalog-refresh request --review-digest COMPARISON --session-token-file "$MY_SESSION"
amc a4 catalog-refresh approve --review-digest COMPARISON --approval-request ID --request-digest REQUEST --session-token-file "$MY_SESSION"
amc a4 catalog-refresh apply --review-digest COMPARISON --approval-request ID --request-digest REQUEST --session-token-file "$MY_SESSION"
```

Use `deny` to decline. The requester cannot vote or apply a denied request. Use `--json` to inspect the exact plan and request fingerprints.


An activated compiled plan whose identity binding requires a lease used to deny every native tool call from Studio
tasks, which carry none. P1-67 has Studio mint a lease per native task runtime, and P1-79 has CLI agent runs
(`amc agent-loop run`, and a native schedule pass), SDK native client sessions, `amc acp` sessions and an in-process
`openAgentSession` given no lease, with workspace tools, mint their own (`src/leases/runLease.ts`) while the plan
requires a principal; their delegated children inherit it. Adapt (P1-61) models the remaining cases as the readiness
item `adapt.plan.nativeSessionsAllowed` (`PLAN_DENIES_NATIVE_SESSION`, `NATIVE_TASK_LEASE:P1-67`, `RUN_LEASE:P1-79`,
`DELEGATED_CHILDREN_INHERIT_LEASE`) rather than hiding them: tasks started before activation carry no lease and are
denied every call.
`L0-IDN-01` also requires a principal, and since P1-78 the lease names the task's signed-in principal, so Studio refuses
at start (409 `PRINCIPAL_UNRESOLVED`) a task whose principal is not an active local `users.yaml` user, a workspace-router
session or the admin token included. A run's lease names the active `users.yaml` user whose username is the OS account,
so a run whose OS account is not one is refused `PRINCIPAL_UNRESOLVED` before its session opens or a delegated child
starts (the CLI exits non-zero, ACP answers -32602). The item lists `PRINCIPAL_REQUIRED` and `NON_LOCAL_USER_SESSIONS_DENIED` and says so.
Every revision now binds `plan.journalEntrySha256` (the active compiled-plan journal's head; any activation, in A4 or
from the CLI, makes an open gate `RESOURCE_DRIFTED`) and `plan.lockDigest` (the shipped catalog's lock, digested without
`generatedBy`, the AMC version that built it, which `verifyCatalogLock` ignores too: an AMC upgrade with an unchanged
catalog moves neither the slot nor Adapt's `plan_lock_drift`). A revision
recorded before these slots existed binds them as null, so its open gates read `RESOURCE_DRIFTED` once: record a new
revision. The same holds for the context slots (`context.contextPluginSha256`, `context.memoryPolicySha256`,
`context.promptPackSha256`) and the operating-profile slots (`operatingProfile.sha256`, the agent's
`amc-operating-profiles/<agent>/a4-<station>.operating-profile.json` files; `operatingProfile.activationSha256`, every
activation record of the agent). Those files sit outside `.amc/`: an entry that is not a regular file (a link, a FIFO)
or a profile directory that is a link reads `RESOURCE_UNREADABLE`. `context.promptPackSha256` is a digest of what the
agent's latest prompt pack says: every member except its signatures, and the pack without its build id and build time.
Aspire's Build builds the pack right after it writes the agent config, so the revision Build records binds it. Studio's
prompt scheduler rebuilds every pack on the signed prompt policy's cadence (every 24 hours by default) with a new id,
time and signatures; when nothing the pack says has
changed, the slot does not move and open approvals stay open. A pack whose prompts, allowlists or any other
content changed moves the slot, and an open gate reads `RESOURCE_DRIFTED` until it is requested again. AMC's own
forecast notices are not part of the pack: the AI is never told them, so a new one moves nothing. (Packs of version
1.1.1 and older hold up to five, so an approval that was bound to such a pack moves once, at the next rebuild.) A
finding that has to stop the work freezes the agent, and a frozen agent is offered no approved example. A revision
recorded before this digest existed binds the archive's sha256, so its open gates read `RESOURCE_DRIFTED` once: record a
new revision.
Under an active plan, Studio mints a native task's lease with the workspace lease key, which Studio's vault holds: while
that vault is locked, `adapt.plan.nativeSessionsAllowed` reads WAITING (`LEASE_NOT_ISSUED`, `VAULT_LOCKED`). A CLI, SDK,
ACP or in-process run with workspace tools signs its own lease with the vault of its own process (`AMC_VAULT_PASSPHRASE`),
which the item does not read; a run whose process cannot open it mints no lease and is refused. The item decides
from the journal head the head revision bound only while that head is current: a head moved since (an activation from
the CLI, another project or this one) or a journal that no longer verifies reads NOT_EVALUATED
(`PLAN_HEAD_MOVED_OR_UNREADABLE`), never `NO_ACTIVE_PLAN`.

## Assemble: building the agent

In **Setup**, choose the work, whether the agent may act, and the AI. **Practice AI** gives made-up answers at no cost. If the agent may act, AMC runs it. Select the tools it may request and check their limits. Otherwise, choose AMC or your own program.

Assemble turns the approved brief into a built agent: the native path through Studio's native tasks, or an external
framework through a scaffold, connect instructions and a trace import.

- **Ask and Understand.** Assemble asks for capabilities, autonomy (`advise`: no tools; `act_with_approval`: the signed
  workspace tools), tools, MCP connectors, the build provider (`stub`, or `provider:model`), existing systems, budget,
  the engineering path, validation checks and, optionally, a declared workflow. Understand carries `riskTier` and
  `stations` from Aspire (change them there) and reads the tool pipeline's readiness, the doctor's checks, the native
  task limits, providers (credentials by reference and `configured` only, never a value), tool scope and validation
  config from Studio's own native task service, the frameworks, mechanic profiles, the compiled plan (and whether it
  shows the `workflow` tool), the open `outcome_unknown` executions and the path table.
- **Paths.** Each path has an IntegrationClaim: which boundary enforces it, what its evidence can reach and what it does
  not cover. Native is `tool_pipeline`. `claude-code` (`hook:PreToolUse`, P1-23) and `pi` (`pi:tool_call`, P1-22) are
  read from their adapter claim manifests (`docs/adapters/manifests`): `supported` when the manifest's tool-call hook
  enforces and blocks on failure and a conformance receipt backs the pinned harness versions (the path table names
  them), `preview` when the manifest does not back that claim, `unsupported` when there is no manifest; the framework
  paths are gateway-only previews (P1-54). An unsupported path or plan item stays listed with its
  key, and the stage completes only after an owner acknowledges it out of scope with a reason.
- **Choose the least access.** Start with **Give advice only** for a writing task. To work with files, choose
  **Use tools, and ask before a change** and select the tools you need. For example, pick **Read files** to check a document.
  A file digest check needs `fs.read`. A command check needs `bash`. A missing tool never gets added just to run a check.
  Review the names on the native plan before approving it. Reading runs without a question, and a change asks. The rules
  of the folder can ask more often.
- **The plan is the limit.** Once Setup was carried out, a run of this agent gets the tools that its plan names, as far as
  the signed list of the folder has them too. This counts for a chat and its copy, a plan by the clock, `amc chat --agent`,
  `amc ask`, a chat in an editor and the helpers that the agent sends. An agent with **Give advice only** gets no tool: the
  folder, the web and tool programs stay closed for it. AMC reads the limit from the signed plan when a run begins. An
  agent whose plan does not check out gets no tools. A new plan can name more tools. They count as soon as the new Setup
  is carried out.
- **Where the plan is no limit.** It does not reach a program that works outside AMC, such as an agent that AMC only
  watches. An agent whose Setup was never carried out, or whose older plan names no tools, has the list of the folder. A
  chat with another agent follows the plan of that agent. An answer that is running keeps the tools it began with.
- **What stays fixed.** Native Assemble records the chosen names and signed policy digest in the graph, saved preset and
  task. The task keeps this limit on resume and fork. To start a background job, explicitly select both
  `job_start` and `bash`. To review another agent’s requests, select
  `acp_delegate_permission` with `acp_delegate`. AMC never adds the other permission for you.
  A changed policy calls for a new review. A plan created before
  individual tool selection that asked for fewer tools must be proposed again. Older API clients that omit `tools`
  with `act_with_approval` request all supported signed tools. New plans list each one. External runtimes must enforce
  their own selection. A text reply by itself cannot establish that the agent used a tool.
- **For integrations.** `POST /api/v1/native-tasks` accepts an optional `toolNames` array for an interactive task with
  `tools: "workspace"` and the matching `toolsDigest`. Use 1 to 64 distinct supported names. An empty selection is invalid.
  To request no tools, send `tools: "none"` and omit both fields. In ACP, repeat `--workspace-tool` with
  `--expected-tools-digest`. A saved A4 selection requires the original high-risk approval setting when run from the CLI.
- **Propose** records the plan: the typed graph with the agent's permissions, tasks by executor (`deterministic`,
  `native_turn`, `workflow`, `human`; `human` is a command for you to run, never run by AMC), the preset, the build session, the
  validation plan and the baseline Enforce manifest, which must be ACTIVE: pending Enforce drift is reviewed in Enforce
  first, never applied unseen by Assemble.
- **Workflow.** A declared workflow (JSON: `agent`, `verify`, `parallel` and `pipeline` nodes, at most 64; `verify` is
  described in `docs/NATIVE_WORKFLOWS.md`) is checked as data
  when you answer and needs autonomy `act_with_approval`. It runs only through the agent's `workflow` tool, each helper
  through `spawnSubagent` (depth limit, signed handoff packet, declared scope, a started/completed pair); AMC never
  starts helper agents on its own. Studio's native build sessions compose no delegation, so the plan lists the workflow
  as unsupported (`NATIVE_TASKS_NO_DELEGATION`) and it stays listed until an owner acknowledges it out of scope. Once a
  compiled plan is active its `visibleTools` hide the tool unless the signed tools.yaml it was compiled from lists it
  (the built-in default list does not), and the plan names that denial
  (`C6_COMPILED_POLICY_DENIES`, with the plan revision and its tool-pipeline controls); an unreadable plan counts as
  hiding it.
- **Build** (an owner) signs the agent's preset into `.amc/agents.yaml` (the presets file is verified and parsed from
  one read, and the bytes written are the bytes signed), writes the typed graph and journals one native
  build session in its revision; Studio starts it after the step is recorded, on its one native task service (the
  four-session limit and its sweeper are shared with every Studio task). Further turns, cancel and resume use the native
  tasks page as the session's owner; the Build card loads the owner's build log with the same cursor contract. Build
  refuses, before any write, a session start Studio's native tasks would refuse (`ANSWER_INVALID:validation` or
  `ANSWER_INVALID:capabilities`): a check missing from the operator's config, a file check without `fs.read`,
  a command check without `bash`, more than 8 checks or repeated check IDs. It also refuses, before any write, a native workspace-tools session
  whose lease would name no active `users.yaml` user under a plan that requires one (P1-78): under a plan whose identity
  binding requires an agent lease and a principal (`L0-IDN-01`), Studio's native service names the session's own
  `users.yaml` user in that lease and refuses anyone who is not an active local user, a workspace-router session
  included, so Build answers 409 `PRINCIPAL_UNRESOLVED` first instead of journaling a session that could never start.
  Other lease-mint failures, a revoked or unreadable `lease` key (`LEASE_UNAVAILABLE`) or a plan that does not verify
  (`POLICY_UNVERIFIED`), still surface as the session's start error after the step is recorded. A build session that
  failed before its runtime opened a session, or never started, has nothing to resume: its owner presses Build again at
  Build (`allowed.review` carries `BUILD_RETRYABLE`), which runs every check a first Build runs and journals a new
  session in a new revision. If the work started and then failed, resume it in Chat. Choose **Pause this chat**,
  then **Go on after a break**. This keeps the original record. Propose already leaves such checks out of the plan and lists them as
  unsupported (`NOT_IN_VALIDATION_CONFIG`, `VALIDATION_SCOPE_REQUIRED`), and builds the prompt from the capabilities with
  control characters removed, cut by code point.
  With the `stub` provider and autonomy `act_with_approval`, the stub calls the first tool it is offered; when that
  call needs approval, the turn waits for it (the call can need two). That wait does not count against the turn's ten
  minutes; it ends when the approval request expires, so decide the pending approval before then, or build with
  autonomy `advise` (no tools). A build session keeps eight steps and 1,024 output tokens per model request, however
  long an answer an ordinary chat may ask for.
- **External path.** After Build and before Review, an owner can write the path's scaffold, the bridge contract tests
  and the agent's policy pack into a new workspace directory outside `.amc/` (the record binds a manifest of every
  file's sha256; the files are written after it commits), get connect instructions (the lease token is shown once and
  never stored; the record keeps the leaseId; the lease names the owner who asked for it when they are an active
  `users.yaml` user, and under a plan whose identity binding requires a principal anyone else is refused 409
  `PRINCIPAL_UNRESOLVED` before a lease is minted, P1-78), and import the agent's traces through the neutral importer (originals
  retained; imported traces are self-reported). A source already imported is refused (`IMPORT_EXISTS`): an existing
  import, which an earlier record may name, is never rewritten or rolled back. Whoever scaffolds, connects or imports
  counts as a builder of the stage: they cannot approve its completion gate or the `a4.assemble.apply` request. The scaffold directory and the import source are workspace paths of
  plain names with no symbolic link on the way (each component is checked; `PATH_NOT_PLAIN` otherwise), so a link
  such as `docs -> .amc` cannot lead either into `.amc/`. A bounded first task through `createForeignRunner` is not run: a foreign
  child runs only under `spawnSubagent`, which Studio's native tasks cannot do (`NATIVE_TASKS_NO_DELEGATION`); the plan
  gives a supervised command for you to run.
- **Review** checks that the signed first submission matches the request recorded at Build, including the prompt.
  A mismatch stops Review with `BUILD_SESSION_MISMATCH`. This check covers the first accepted request only. Inspect
  subsequent turns and provider processing separately. The owner must resolve a running, failed or still open session
  (`BUILD_SESSION_OPEN`). Verify the session on the native tasks page, which
  closes it, so it takes no turn after what approvers approve. AMC's `verifyAgentRun` is an integrity self-check (`workspace-key-consistency`, `SELF_CHECK`) with its
  verifier report attached; a session with no head event is not evaluated. Review also records each session's
  effective-policy receipts and their downgrades, listed from the session's signed `EFFECTIVE_POLICY` ledger rows (a
  receipt file that is missing or does not hash to its row reads unverified, `RECEIPT_MISSING`), and four execution phases (admission, model completion, side-effect
  completion, evidence verification). On the stub provider every ref about the agent is `synthetic_example` and the
  review reads "tool pipeline observed on a stub model; agent behaviour not evaluated". Review records the agent's
  lifecycle stage as `lifecycle/state.json` holds it (`not_evaluated` with the reason when the file is absent or
  unreadable) and advances nothing: the development → testing bridge (design §7 item 9) runs after Activate's `RELEASE`
  (below), so Assemble's `lifecycle_bridge` reads NOT_EVALUATED with `KEY:A4_LIFECYCLE_WRAPPER`. `unit_tests_passing` needs every
  pinned check executed and passed on a non-stub provider. Review itself records no observed ref yet: it does not
  reference the session's runtime-written rows as ledger refs. Every answered capability is `not_evaluated`: nothing
  maps a check or a session output to it.
  `composition.compositionDigest` and `composition.policyDigest` are not recomputed per session yet (`composition_bound`
  is not evaluated); the reviewed receipts are bound through the review.
- **Completion** runs the effect `a4.assemble.apply`: an owner opens the effect gate once the completion gate has its
  quorum, project approvers decide that second engine request from the A4 card (bound to its request digest), and
  `complete` applies the reviewed Enforce resources as the agent's active manifest with a signed receipt. A failed apply
  leaves the gate consumed and offers one owner retry. A vote that consumption would refuse (separation of duties, the
  revision's builders, a host session on a regulated project) is refused when it is cast.
- **outcome_unknown.** A cancelled or failed journaled call blocks the agent's journaled calls and this stage
  (`no_open_outcome_unknown`). The Outcome unknown card requests a resolution (the operator's statement, an
  `amc.action.resolve` engine request), another project approver or owner decides it from the card, and the resolution
  is recorded once A4's dual control holds: approvals bound to the request from members other than the operator, the
  principals who built at Assemble and the owners of its build sessions, two distinct live-checked identities when the
  project is regulated. The engine request is filed at that floor (at least 1 approval, 2 distinct users when regulated)
  even when the action class's rule asks for fewer, so it stays open until A4's quorum can be met. The note is sealed in
  the project's blob store; the
  engine request and the action journal carry only a reference naming the sealed blob and the note's sha256. The
  resolution is the operator's statement, `self_reported`, never observed. A denied or expired request is requested
  again from the same card. If the journal settled a resolution but its project record was refused, the item stays
  BLOCKED (`RESOLUTION_UNRECORDED`) and the card keeps "Record the resolution" for it. Decisions cast from the card on
  engine requests are mirrored to the human action log (`HUMAN_APPROVAL_DECISION`), as Studio's approvals page does.

## Adapt: the compiled plan and the agent's context

In **Rules**, name the people, languages and kinds of work. If rules still need facts, choose **Answer** to see just those questions. A strict plan needs the answers. Otherwise a project owner can choose **Go on without the answer** and record a reason. Those rules stay open in the record.

**None of these** declares that no listed use case, data class, organisation type or domain fits. AMC records the member’s assertion as an empty list in the profile. Send `["none"]` alone for `useCases`, `dataClasses`, `entityTypes` or `domains`. **I do not know yet** leaves the fact open.

Adapt makes the agent specific to its audiences, markets, sector and data: applicability, signing, activation and the
conformance statement, then the context plugin and its probe, the memory policy, the operating-profile widenings and
the agent's prompt pack.

- **Ask and Understand.** Adapt asks for audiences, workflows, preferences, languages, accessibility, the compiler's
  nine facts (jurisdictions, primary station, domains, roles, entity types, risk class, use cases, data classes; the
  stations are carried), excluded uses, data residency, retention and processors, and deployment needs. Understand
  carries `markets` and `stations` from Aspire. An empty or `unknown` fact stays unknown (null) and is never guessed;
  `jurisdictions` left empty uses the carried markets. Every fact is the member's assertion (`provenance: asserted`,
  source `a4:<projectId>@r<revision>`). Understand compiles the plan with `compilePlan` on that profile and the
  workspace's signed `.amc/tools.yaml` (`signedTools`, read and verified by `compileInputs`, as `amc catalog
  compile` reads it: its tools are the plan's visible tools and the plan binds its SHA-256; with no tools.yaml, the
  built-in default list; one that does not verify is the compile refusal `TOOLS_CONFIG_UNVERIFIED`) and records the
  applicability per requirement with its reasons and missing facts, each citation's `appliesWhen`, the register entries
  of the stations with `verified` as recorded, the reporting-clock candidates (each `NEEDS_CLASSIFICATION`, with
  `CLOCK_REVIEW_STATUS`), the signed configs' states and the active plan's head. The missing facts name the questions
  that resolve them. An answer given before a carried question had any value at Adapt, and current then, is stamped
  against the values Understand carries, so the first carry does not mark it stale; one given against another, earlier
  carried value stays stale. A carried question the earlier stage left empty (Aspire's `markets`, Adapt's
  `deploymentNeeds`) keeps the answer a person gives at the later stage; once the earlier stage has a value, it wins.
- **Explain** quotes the catalog's own notice at every level, never a sentence of Adapt's: "Every record here is `experimental`. An agent drafted it. Some source documents have been checked and others still need checking. No named expert has approved these records or completed a legal review." (D-08). It renders applicability, missing facts, the required reviews of the completion rule (a role's
  approval is an acknowledgement, not an expert review), activation and the lockout, and what is declared but not
  enforced (data handling: P2-01, P2-02; reporting clocks: P3-23).
- **Propose** freezes the profile, the plan, the diff against this project's previous proposal, the operating scope
  and the declared data handling (`enforcement: none`). Adapt's catalog-sized parts are stored once, outside the revision rows (P2-42): on
  the shipped catalog the compiled plan alone is about 140 to 150 KiB (the catalog lock, the evidence plan, the
  requirements), and the why-view, the register entries, the clock candidates, the explanation and Review's control
  lists grow with every station, past the 256 KiB specification limit. Each Adapt row binds them by a ref,
  `{ schema: "amc.a4-derived-ref/v1", kind, sha256, digest }`: kind `compiled-plan` for the plan (at `plan` and
  `understanding.facts.plan`; `digest` is the plan's own digest) and kind `json` (`digest: null`) for
  `understanding.facts.requirements`, `.register` and `.clocks`, `explanation.facts`, and
  `review.conformance.controls` and `review.statement.controls` when larger than 1 KiB. The canonical bytes are written,
  after the release secret scan, to `a4-projects/<projectId>/derived/<sha256>.json` (plain directories, no link on the
  way). Every reader (readiness, Build, Review, activation, the producers) gets each part back checked against its ref;
  a missing file, other bytes, a ref that does not parse or a ref of the wrong kind for its place is
  `409 A4_INTEGRITY_FAILED` on every route that loads the project, never an empty part, and `verifyA4Chain` reports it
  as `A4_DERIVED_MISSING`, `A4_DERIVED_MISMATCH` or `A4_DERIVED_REF_INVALID` with the sha256. Restoring the file (any
  copy with the same bytes) heals it. `GET …/revisions/:n` answers the stored form, so its `spec` still hashes to
  `specDigest`; `GET …/revisions/:n/resolved` (`amc.a4-revision-resolved/v1`) answers the spec with every part put
  back and checked exactly as above (fail closed), with the stored form's `specDigest`, and is what the Studio pages
  read. The parts hold AMC's compilation of the catalog, the register and the explanation renderings of it, with no
  member free text, so they are stored plain: erasure leaves them and a verifier needs no key to read them. A revision
  recorded before P2-42 carries its parts inline and is read as it is. The 256 KiB limit is unchanged; a project on
  all seven stations stores about 15 KiB per Adapt row (about 810 KiB resolved). **Build** signs the plan (`CONTROL_PLAN`, checked against this
  workspace's keys: a local audit trail). Build is an owner's, as at Aspire and Assemble: it signs the plan and re-signs
  the agent's Enforce manifest. Before it writes, the agent's resources must match its signed Enforce manifest (else
  `409 ENFORCE_DRIFTED`: review the drift in Enforce and re-baseline it there), and it re-writes the manifest only when
  its own writes moved nothing but the agent's memory directory, signed: a manifest that cannot be written or signed is
  refused before anything is published (`requireSignature`), and Build is refused with 409 and that code
  (`MANIFEST_SIGNATURE_INVALID`, for example) with its writes put back. A plan weaker than the plan this project put in force
  is refused (`POLICY_WIDENING_REFUSED`); when the weakening is the tools.yaml binding (its digest dropped, more visible
  tools or a wider tools entry) it adds `TOOLS_CONFIG_CHANGED` and says to re-sign tools.yaml or rebuild the plan instead
  of changing the answers. Every refusal comes before Build writes, including the router's own size
  (256 KiB) and credential checks of the record Build makes (`413 INPUT_TOO_LARGE`; Propose already refuses a proposal
  that leaves Build no room). Build stages the memory policy and the context plugin in memory, named by their sha256, and
  publishes them, then re-writes the Enforce manifest, only inside the governed transition once its role, readiness,
  step and stale-head checks passed; its outputs are sealed after that. When a write fails, or the commit is then
  refused (the head moved twice, the ledger mirror could not commit, a replay answered), the memory policy, the context
  plugin and the Enforce manifest and its signature are put back as they were, and the Enforce snapshot and the output
  blobs it added are removed, so no change stays behind that no revision records. **Review** is an owner's too
  (owner mode): it signs the control results with the workspace auditor key. It refuses with `409 RESOURCE_DRIFTED` when
  the memory policy, the context plugin or the agent's Enforce resources moved since Build, then evaluates every
  requirement with `evaluateControl` (no loader binds runtime rows to catalog evidence contracts yet, so each reads
  `not_evaluated`; a requirement whose control the shipped catalog no longer holds stays listed, `not_evaluated` with
  `CONTROL_NOT_IN_SHIPPED_CATALOG`), writes the set signed (`CONTROL_RESULT`) under
  `a4-projects/<projectId>/control-results/` (each directory made plain, never through a link) and reads it back. Only
  two read-back outcomes are local limits, recorded `not_evaluated`: a notary-route signature (the pinned notary's key,
  which does not verify under this workspace's keys) and a workspace key the operator's trust list does not pin
  (`ISSUER_NOT_PINNED`). Anything else (missing, changed, unsigned, a signature that does not verify, a distrusted or
  revoked signer, bytes or a shape that do not parse) is an integrity failure: `adapt.control_results_signature` reads
  BLOCKED (`CONTROL_RESULTS_INTEGRITY_FAILED`) and holds the gates. Readiness and the conformance view check the file
  again on every read, so a results file edited or deleted after Review reads the same way. Nothing in Adapt is an
  observed ref.
- **Context plugin.** Aspire's Build already writes the job part of this file, signed. So the AI run of Setup and
  every chat with the agent in Studio are told it from the start. `amc chat` and `amc ask` give the AI the same text
  as a part of the runtime context, and each message checks the file again. With `--shape` it stands in the
  instructions of the question. Work at a set time from the terminal (`amc native-schedule`) and `amc acp` started
  by an editor do not read the file. A later Aspire Build replaces the job and keeps the other sections, behind the
  attribution that they were written with. A file that fails verification stays as it is. Aspire's Build then
  records `contextPlugin: { built: false, error: "CONTEXT_PLUGIN_UNVERIFIED" }`. The readiness of every stage reads the
  file as it stands now and shows the optional item `chats_told_rules` while it does not verify. Adapt's Build writes the file anew. The file has to be the one that the newest Build of the
  project wrote (its checksum stands in the specification of that Build). An older signed file fails verification, and so does
  a file that is gone while its signature is still there or a project that is not retired wrote it. In these two cases, and
  as long as Adapt never built for this agent, Aspire's Build writes the job anew. A chat that starts without the file says
  so, and a regulated workspace starts none. `amc chat`, `amc ask`, planned work from the terminal, `amc acp` in an editor
  and accepted work over the wire read the same file. This file and the prompt pack share 64 KiB, the room for a chat's instructions. A longer text is
  refused before Build writes anything. Adapt's Build writes the job from the signed-off brief (name, goals, who gets its answers, limits, what it must
  never do and what makes an answer good) and the members' audience, market, sector, language, accessibility, data-handling and
  regulatory-note answers as one attributed context plugin (`# A4 context: <section>`, source
  `a4:<projectId>@r<revision>`, order 160, the catalog's notice quoted) to `<agent>/a4/context-plugin.json`. The
  in-process turn uses `extraContextPlugins` of `runComposedTurn`. Studio native tasks also load the signed plugin into
  the system prompt after verifying it with the workspace keys. At Review, AMC checks the agent's native sessions
  for the plugin text in a signed system prompt. A match makes `context.native_delivery` ready. Without a match,
  delivery stays `not_evaluated`. This check says nothing about delivery to a deployed agent.
- **Context probe.** `POST /api/v1/a4/projects/:id/stages/adapt/probe` (after Build; owner; owner mode) runs one
  in-process turn on the stub provider, with no network and no credential, with the plugin as an extra context. A4
  composes the turn and writes nothing into its session: no tools and no receipt of its own, and no lease, which no
  call needs: the identity binding of an active plan is checked per tool call, and the turn makes none. The runtime writes an
  effective-policy receipt only before a governed tool call, and this turn makes none, so there is no receipt to cite.
  The probe checks that the run's signed `user/message` row carries the plugin's exact text and reads the turn's signed
  `turn/end` reason, and records the session's own signed `session/open` row (which names the agent) as a `ledger_event`
  ref, `synthetic_example`: A4 ran the turn on the stub provider, so it is never observed. The session is named
  `a4probe-<uuid>`, and the A4 store records any ref to one of its rows as `synthetic_example` with no trust tier,
  whoever cites it (`POST …/evidence` included). Outside A4, ledger scoring reads those rows as it reads any
  `amc agent-loop run --provider stub` turn's: the runtime stamps native rows `OBSERVED`, and a session-level synthetic stamp
  needs the session spine. `context_reaches_runtime_frame` stands on AMC's check
  of the `user/message` row (named `SNAPSHOT:<row>`), made by the probe and again by Review, in the implementation
  section ("observed in-process, not in a Studio native session"). A turn that did not end `complete` (blocked, error,
  cancelled, max steps: `PROBE_DENIED`), a row without the text (`CONTEXT_NOT_IN_FRAME`), a session row that no longer
  resolves (`PROBE_REF_UNRESOLVED`), or a row Review finds gone or changed never satisfies it. Whoever runs the probe
  counts as a builder of the revision, so they cannot approve the completion gate or the activation. Delivery to a model
  (`model_delivery`) is `not_evaluated` on the stub provider. The item is mandatory once Adapt is built, so a regulated
  project's plan is activated only after the probe. A workspace whose session store is JSONL has no ledger row for the
  ref: the probe is refused before any turn runs (`409 PROBE_NOT_RECORDED`, `SESSION_STORE_JSONL`),
  `context_reaches_runtime_frame` reads NOT_EVALUATED and is not mandatory there, and `context_probe_unavailable` waits
  in its place until an owner acknowledges it with a reason: such a project completes only with that acknowledgement on
  the record, the plugin's delivery not evaluated.
- **Memory policy.** Four optional questions (privacy class, retention days, review days, consumers) build
  `amc.a4-memory-policy/v1` with `ReasoningMemoryItem`'s field names. An empty answer takes the stated default
  (restricted, 90 days, 30 days, every consumer), labelled `default`. Build writes it to `<agent>/memory/policy.json`,
  inside the agent's `memory` Enforce resource, and re-writes the signed Enforce manifest after it; Review re-reads the
  bytes Build wrote, and other bytes, even ones that parse, read BLOCKED (`MEMORY_POLICY_CHANGED`); until Review has
  re-read it, `memory_policy_present` says `REVIEW_RECHECK_PENDING`. Enforcement is
  `advisory`: the reasoning-memory writer does not read the file yet.
- **Permissions.** Understand builds the primary station's operating profile in memory (deterministic bytes) and
  compares it with the current verified configs through `planActivationWidenings`, a read-only view of the comparison
  `activateOperatingProfile` runs (no write closure leaves that module). It writes no file and signs nothing: the auditor signature that makes a profile activatable stays the owner's
  `amc domain apply --sign-profile` on a profile they emitted and reviewed. `profile_no_widening` lists each widening as
  `scope_changed` (`POLICY_WIDENING_REFUSED`) until a project owner's revision answers `acceptWidenings` with exactly
  their digest. A4 never passes `allowWidening` and never activates a profile: activation stays the owner's
  `amc domain apply --activate-profile` after review. Not built yet (`KEY:A4_PROFILE_EFFECT`): the effect
  `a4.adapt.activate_profile` (design §6.1), the per-agent `gatePolicy.json` and lease-cap proposal, and building a
  prompt pack.
- **Prompt pack.** Aspire attempts to build the agent's prompt pack. Adapt checks its signature during Understand and
  Review (`adapt.prompt_pack_signature`). Studio native tasks load the verified provider instructions into the system
  prompt. A guided example stops if a present pack or context plugin fails verification. The pack asks for
  `evidenceRefs` for strong claims and for `UNKNOWN` when evidence is missing. A model can still invent a reference.
  The signed run records a prompt fingerprint. That fingerprint alone cannot tell you which instructions were loaded.
- **Conformance statement** (`amc.a4-conformance-statement/v1`): five dimensions per control and counts, never a
  percentage. `GET /api/v1/a4/projects/:id/conformance?stage=` and the `amc_a4_conformance` MCP tool return it: Adapt's
  from the results its newest Review recorded, with the results file checked again (one that no longer verifies reads
  `not_evaluated` with its reason), and with the owner's out-of-scope settlement, the sources acknowledgement and the
  deferred-activation acknowledgement (`activationAcknowledgement`) on that Adapt revision as readiness counts them (one
  readiness ignores, such as `plan_unresolved`'s on a regulated project or `plan_activated`'s while activation is due,
  is not listed); once its completion gate is consumed, the acknowledgement in force then stays on the statement after
  it expires and after Activate records new revisions, and an Adapt revision the head moved past without consuming that
  gate (a reopen) lists none. Review's own record of the statement carries none of them: no
  acknowledgement that counts on the revision Review records exists yet. Every other stage, and Adapt before its Review, carries no
  plan and says `not_evaluated`. `not_applicable` comes only from the plan. A mandatory requirement left unresolved keeps
  `plan_unresolved` WAITING; an owner may record it out of scope with a reason (Acknowledge), and it then stays
  unresolved in the counts with `OWNER_OUT_OF_SCOPE` and `OWNER_ACKNOWLEDGED` (a true exception is P2-24). A regulated
  project activates only a ready plan: there `plan_unresolved` carries `REGULATED_READY_PLAN_ONLY` and takes no
  acknowledgement.
- **Completion.** A regulated project activates its plan at completion through the effect `a4.adapt.activate_plan`
  (`plan_activated` waits from Review on; it never holds the direction gate). Once the completion gate has its quorum,
  an owner opens it: who may open it and that quorum are checked before anything is filed; then `signPlan` files the
  plan review (`SECURITY`, two distinct people when regulated) and approvers decide it from the A4 card. `complete`
  verifies that grant and re-checks separation of duties and membership; `activateControlPlan` then consumes it itself
  (`activate-<digest32>`, recorded on `EFFECT_FINISHED`). A failed activation is not retried in place: re-open the
  effect gate (only after a failed, unfinished attempt; on a consumed gate anything else is `409 A4_GATE_STALE`,
  `consumed`). Only a ready plan activates: opening the review on a blocked plan is `409 PLAN_BLOCKED`, and on a plan
  whose bound tools.yaml digest is not the workspace's verified tools.yaml now (re-signed, added or removed since Build;
  absent on both sides matches) `409 TOOLS_CONFIG_CHANGED`: build the plan again. A weaker plan whose weakening is the
  tools.yaml binding adds `TOOLS_CONFIG_CHANGED` to `PLAN_WEAKENS_ACTIVE_PLAN`. Whenever
  activation is due or opened, `plan_activated` is BLOCKED from Review on for a plan `activateControlPlan` would refuse
  (`PLAN_BLOCKED`, `PLAN_WEAKENS_ACTIVE_PLAN`, `ACTIVE_PLAN_UNREADABLE`); before Review the same codes show on a WAITING
  item that is not mandatory, so it never holds the direction gate. An active plan activated before a catalog change
  fails its lock check when the policy loads (`ACTIVE_PLAN_LOCK_MISMATCH`, recorded as Understand's and Review's active
  plan); a restore cannot fix that, so Adapt shows a WAITING `active_plan_lock` item, not mandatory, that says to
  recompile and re-approve: build the plan on the shipped catalog and activate it. A workspace has one active plan for every agent:
  activating replaces it, and `activateControlPlan` refuses a plan weaker than the active one. Each project's plan
  carries its own agent's budgets, so another agent's active plan makes this one weaker (`PLAN_WEAKENS_ACTIVE_PLAN`) and
  opening the review is refused before any gate is consumed. Understand and Review record the active plan's profile:
  only when another profile's plan is active and this plan weakens it (activation is then certain to be refused), as
  read at the plan journal head the head revision binds (`plan.journalEntrySha256`) and unmoved since (until the
  completion gate is consumed), is a regulated project's activation deferred. `plan_activated` then waits with `PLAN_ACTIVATION_DEFERRED`,
  `ACTIVE_PLAN_OF_ANOTHER_PROFILE`, `REPLACES_ACTIVE_PLAN`, `PLAN_WEAKENS_ACTIVE_PLAN` and `WEAKENINGS:<n>`, mandatory
  from Review on, until an owner acknowledges it with a reason (after Review, before requesting the completion gate); the conformance
  statement records that acknowledgement, and the project completes with its plan signed, not activated, until per-agent
  plans exist. Another profile's plan this one does not weaken (or weakenings not recorded, or recorded at another journal head) leaves activation due, and a
  regulated project's plan that is not ready reads `PLAN_BLOCKED` either way. A non-regulated project completes with the plan signed and not activated
  (`PLAN_SIGNED_NOT_ACTIVATED` once Build signed it); an owner may still open the effect, before completing: once the
  completion gate is consumed without it, it cannot be opened there. An activation that started and has not finished
  reads `PLAN_ACTIVATION_NOT_FINISHED`. Any active plan makes a project regulated: its own activation (`EFFECT_FINISHED`)
  does at once, and every project's next revision in the workspace records the active plan's head. That stays the
  remaining limit: a project whose revisions recorded another project's active plan keeps the regulated quorum and
  identity floors (two distinct keys, live-checked identities) although its own plan is not activated. Under an active plan, Studio native tasks with workspace tools started after activation run under a lease
  (P1-67), and CLI agent runs, SDK native client sessions, ACP sessions and in-process sessions with workspace tools
  mint their own for the OS account's active `users.yaml` user, which their delegated children inherit (P1-79); tasks
  started before it are denied every call.
- **Decide whether to apply the plan.** A signature keeps a record of the plan. On a standard project, choose **Answer three questions** before finishing if the plan should apply to every agent. The owner confirms where evidence can stay and opens a separate review. Once the votes are in, **Apply rules to every agent** finishes this step. To keep the existing rules, choose **Finish with signed plan only**. That closes the opportunity to apply the plan through this approval. Regulated projects require activation unless the documented deferral applies. **Applied at completion** describes what happened then. Check the active workspace plan for today’s rules.

- **Switch the rules on.** After sign-off in Rules, choose **Answer three questions**. The plan applies to every agent here once switched on. With **Not now** you finish with the signed plan on record. Switching it on later takes another approval.

  In a new local workspace, choose where this computer stands. Check where copies and backups go too. AMC records your declaration and cannot verify the location. If an operator keeps the records elsewhere, have them set up the destinations first.

  Choose which AIs agents may ask. Check the agent’s AI and the practice AI, both selected when available. Leave practice on for future offline checks. A local program on this computer uses its place. For a company, declare where it answers. If it answers elsewhere, name the contract, decision or other basis and who checked it. Leave the AI out if you cannot tell.

  Read the paper and choose **I checked this. Save it and ask the others**. Where an AI answers at an address of its own, the paper names that address. Saving the list immediately restricts requests. Existing lists stay in place. After the required people agree, choose **Switch the rules on for every agent**. Under **House rules**, an owner can remove an AI immediately, even while a change to the list waits. With a plan on, adding an AI or changing its address, place or reason needs at least two other people to say yes in **Approvals**. An owner then chooses **Use the new list**. Without an active plan, one owner decides. A pending plan vote holds the settings it covers.

  **To try the approved plan**, select the built-in model on a supported Mac during first setup. This choice starts off. Wait for approval and completion of Adapt. Changing the list requires a fresh approval for this example. The project creator must still be signed in as an owner on the same computer. Open the project in Activate and choose **Try an example under this plan**. Write a made-up example, choose **Review this run**, read the exact text, then choose **Run on this Mac**. Each run allows one text reply. The model has no tools, network provider or permission to release anything. Check its answer before using it. Keep real records and consequential decisions out of this example.

  **To check the record**, choose **Save evidence** and keep the **Run check code** separately. The signed summary records the plan, activation, storage and review request fingerprints. The request fingerprint is the SHA-256 of the request ID shown under **Check the approved plan and model**. The app checks the active approval and the project again as the model starts. The offline checker validates the signed summary against the code you supply. A signature cannot establish that the original decision was right, that the output follows every rule or that the location declared by the owner is accurate.

  **When you vote**, follow **Review plan and storage** from the inbox. Read the storage place and permitted AIs above your reason. Check the location, hosts, ports, paths and fingerprint in **Check destinations and fingerprint**. If the request changed while you were reading it, use the current request. Changing settings between votes needs another review. The general approval buttons and approval commands cannot decide a project plan. If the inbox cannot find the current request, open the project and check the latest plan. A project approver’s denial still closes the request.

  Stay signed in until AMC sends the example. If you sign out, change accounts or lose your owner role during startup, sign in and review the example again. Each approved project can run one example at a time. If Studio closes before the run starts, reopen this project and choose **Open pending request**. Use **Check status** or **Cancel pending start**. If a catalog hold restricts Studio, [review the catalog and restart Studio](#resume-work-after-a-catalog-update) first. If the project no longer shows the request, sign in as the same person, open **Run a task** and find the request under **Your tasks** for that agent. Choose **Cancel pending start**. This frees a place for another task. **Show archived tasks** includes the stopped request. A session can open during cancellation without being attached to the task. If you see an attached session, check its record before trying again. Cancelling cannot recall an input already sent. AMC checks the signed task when you retry the same request. A new request cannot replace a pending run. Two-draft workflows and station exercises each need their own review in Aspire.


  **If your policy requires a signature**, open **Plan activation** and choose **Sign decision**. Choose Approve or Deny, select a meaning and write your reason. Choose **Show what I will sign**. Read the statement, check the location and re-enter your own workspace password. Check for the recorded decision before trying again if the page lost its connection. Changing members withdraws a request on an open completion gate. The owner must obtain a new completion before another plan vote.

  **If activation fails after completion**, leave the project unchanged and select **Re-open the plan review**. The owner’s open page updates as each person votes. Check the names under **Plan and storage reviewers**. While the vote is open, this list shows who has voted so far. AMC checks their current permissions before applying the plan. If it cannot verify the list, Apply and Retry stay unavailable while AMC checks again. When enough eligible people have approved and you have checked their names, choose **Retry activation**. If the request or project changes, read the updated plan before trying again. AMC keeps the earlier completion on record. If someone has already changed the project, enter a reason and select **Reopen Adapt** instead. Check the new version and get fresh approvals before returning to Activate.

  **When you revise this project**, check that the same places and AIs cover the revised plan. Confirm the paper to prepare a signed copy for review. Your current plan stays in force. The revised plan still needs its own review, separate approvals and completion. A changed location, a different project or a blocked rehearsal needs an owner to review the existing rules first.

  If a server or cloud service stores the evidence, or this workspace has settings already, ask the operator to verify the location, transfer permissions and provider destinations. Use `amc residency status` for details. For an active plan, `amc residency profile --out .amc/residency/profile.yaml` exports its pinned profile. An operator signs reviewed settings with `amc residency init --file <registry.yaml>`. Each profile includes the source of every answer, so changing an answer may change the profile digest.

  If storage later stops matching the active plan, Studio holds new sessions for all projects. A4 Build and Chat report `409 NATIVE_RESIDENCY_REFUSED`. Keep the plan paused while the owner checks the signed settings. The same restriction applies to `amc agent-loop run`.

  The following example declares a local US location and a stand-in model. Check the real location and permission for your own task before using it.

  ```yaml
  schemaVersion: amc.residency-destinations/v1
  profile:
    path: .amc/residency/profile.yaml   # written by amc residency profile
    storageUrl: http://localhost/amc-workspace
  destinations:
    - destinationId: this-laptop
      match: { hosts: [localhost] }
      channels: [storage]
      region: { jurisdiction: US, code: us-operator-laptop }
      transferBasis: null
    - destinationId: stand-in-model     # runs inside AMC on this laptop
      match: { hosts: [stub.invalid] }
      channels: [provider]
      region: { jurisdiction: US, code: us-operator-laptop }
      transferBasis: null
  rules:
    - ruleId: us-data-stays-us
      controlId: operator-us-01          # the operator's own id, not a catalog control
      appliesTo: { dataClasses: [health], jurisdictions: [US] }
      allowedJurisdictions: [US]
      acceptsTransferBasis: false
  ```

  Every value is the operator's declaration, signed with the workspace's keys: it is not legal approval and not
  evidence of where data physically resides. A real model provider needs its own destination and region the same way.
  When a model host is not declared, the session opens and its first model request is refused before it is sent: Run a
  task and the A4 project page say that AMC's residency check refused a model provider request because the registry
  declares no model provider destination for that address, and that an owner declares it and signs the registry with
  `amc residency init --file <registry.yaml>` (`amc residency status` shows what the registry declares).
- **Lifecycle bridge.** Adapt's rows (`testing → staging`) are the only source of `controlsSatisfied` for that advance:
  `integration_tests_passing` from executed checks that all passed on a non-stub provider, `security_review_signed`
  only from a `review_record` entry met by an admitted external record (an AUDITOR role vote alone leaves it
  `not_evaluated` with `REVIEW_NOT_INDEPENDENT`), `deployment_plan_approved` from the consumed Activate direction gate.
  Adapt never advances the lifecycle; the A4 lifecycle wrapper (P1-62) does.

## Activate: the release, the package and the leases

In **Go live**, choose one computer or a cluster. Give a host name and optional port, without a path or sign-in details. Check the model names, test and live routes, access and limits per minute. The practice AI has no route. You can enter a model and both routes yourself. AMC prepares files for a person to put in place.

Activate asks where and how the release runs: the target (`compose` or `helm`, both recordable in v1), the
`destinationRef` host that a receipt and AMC's check must name (a host name and port, never a URL with credentials), the
lease scopes, action classes, staging and production routes, models and caps, release ownership, the update policy,
outcomes, monitoring expectations and rollback acceptance. Adapt's `deploymentNeeds` is carried as an answer, and the
destination questions depend on it. Understand reads the lifecycle stage and the controls staging and production
require, the deploy base files, image identity (null: the bootstrap report records no image digest, so
`GET /api/v1/a4/options` answers `imageDigest: null` with its reason), where this Studio runs, freeze, the signing route
of `A4_RECORD` and `A4_PACKAGE`, the DEPLOY approval rule and earlier releases. Explain renders them at three levels.
Propose freezes the release draft (the eight-surface table, package, lease, update, monitoring, rollback and value
plans) and copies the agent's context files and the signed configs into `a4-projects/<projectId>/<revision>/<sha256>`.

The release approval is Activate's direction gate (DEPLOY floor). Once it has its quorum, an owner opens the effect gate
`a4.activate.release` (a second, separately decided DEPLOY request), and `POST …/releases { gateId, expectedHeadSeq,
clientRequestId }` (owner) consumes the release approval and runs the effect inside the request:

1. The package is built only from content-addressed inputs: the Enforce snapshot that the bound resources digest names
   (`snapshots/<manifestId>/files`, each resource digested as Enforce digests it and equal to the signed snapshot) and
   the captured files read by the digest the gate bound. A file edited after the gate opened is
   `EFFECT_FAILED: RESOURCE_DRIFTED <slot>` and no package is written.
2. The package must scan `PASS` for secrets. Only then is the staging lease minted: `WRITE_LOW` at most, the staging
   routes, 24 hours, bound to this workspace and agent, with the release as its work order, naming the owner who ran
   the release when they are an active `users.yaml` user (P1-78; see the principal rule below). A lease that names an
   owner stops working when that owner is switched off ([LEASES.md](LEASES.md#leases-issued-for-a-user)).
3. The manifest (`amc.a4-package/v1`, no absolute path; it names the staging lease by id and scope, never its token)
   is signed `A4_PACKAGE` and the tarball `a4-package`.
   `RELEASE`'s own refusals (`RELEASE_STEP_MOVED`, `RELEASE_STAGE_REDONE`, `RELEASE_ATTEMPT_SETTLED`) are checked before
   anything is minted or signed. A failure that records no release revokes the lease it minted and removes the release
   directory and its tarball files.
4. `RELEASE` records the release (`amc.a4-release/v1`): the eight-surface table (Score, Shield, Enforce, Vault, Watch,
   Comply, Fleet, Passport; Passport reads `not_evaluated` until P0-55), the previous and base release (TUNE lineage),
   the rollback target (the release running in production now: the newest one with a succeeded production deploy row
   that was not rolled back, which the deploy plan's prepared rollback steps also name), the staging lease id and its
   own `A4_RECORD` envelope.
5. Only after `RELEASE` commits does the transparency log get an `a4-package` entry, so a refused release attests nothing
   there. `EFFECT_FINISHED` names the entry; a retry reuses the entry of the same release and package, and
   `GET …/releases/:rid` reads the entry from the log, or shows the reason it is missing. When the append fails the
   release still finishes, but readiness item `package.transparency` is BLOCKED (`TRANSPARENCY_NOT_APPENDED`, or
   `TRANSPARENCY_LOG_UNREADABLE`) until an entry in the log names the release's exact package digest, so the deployment
   approval cannot be requested on an unanchored package. `POST …/releases/:rid/transparency { expectedHeadSeq,
   clientRequestId }` (owner, owner mode; the Activate card's "Append the transparency entry") appends it: idempotent,
   refused `EFFECT_RUNNING` while the release effect still runs.

The response carries the staging token once. AMC stores it nowhere: the request's replay row keeps only the attempt id,
and a replay answers from the chain: `token: null` with `TOKEN_ALREADY_DELIVERED` once that attempt finished, the
attempt's own failure code when it failed, and `EFFECT_NOT_SETTLED` while it has not settled. A failed attempt revokes the lease it minted, and a
retry revokes every lease an earlier attempt of the release minted before minting again. `GET …/releases/:rid` shows the
record with its envelope checked now, each lease's live status and a reason for every surface not evaluated.

The deployment approval is Activate's completion gate. Consuming it runs `a4.activate.production_lease` on its own
quorum and answers the production lease's token once (the answered scopes, routes and caps). The token goes to the
caller, so an owner that gate's quorum counted cannot complete it (409 `SOD_VIOLATION`): an effect's quorum excludes its
caller, as the release effect's engine request already does. A retry of a failed effect applies the same rule against
the keys its consumed grant or gate quorum counted. An effect step that finds the vault locked (the lease key, an
artifact signature) answers 423 `A4_VAULT_LOCKED`. Both effects read the vault's `lease` and `revocation-list` purpose keys (P1-08)
before their first side effect (a revocation, a file, a lease or a signature), so a locked vault (423 `A4_VAULT_LOCKED`) or a
revoked key (409 `A4_KEY_REVOKED`, naming the purpose and the recovery, `amc keys rotate --purpose <purpose>`) fails
them before the effect itself changes anything, and revoking an earlier attempt's lease with the vault locked answers the same code rather than `LEASE_REVOKE_FAILED`.
Any other failure to read those keys (an unreadable or unverifiable key revocation list, an incomplete key set) is 409
`SIGNING_FAILED` with its reason.
The same pre-flight resolves the principal each lease names (P1-78): the owner who ran the effect, keyed as A4 keys
its principals and never read from a body. Layer 0's mandatory `L0-IDN-01` makes every plan Adapt activates require a
principal for every tool call, and a call under a lease that names no active `users.yaml` user is refused; so under
such a plan (or one that does not verify) `complete`, `POST …/releases` and a retry refuse anyone else, a
workspace-router session included, with 409 `PRINCIPAL_UNRESOLVED` before the gate or the engine grant is consumed:
readiness lists `PRINCIPAL_UNRESOLVED` under that caller's `progress` and `retryEffect` at Activate, and the effect's
pre-flight resolves the principal again inside the transaction that would consume the gate or start the retry, so
neither `GATE_CONSUMED` nor `EFFECT_STARTED` is written and step 0 never runs. The effect resolves the principal once
more beside the key reads, before anything is revoked, written, minted or signed, and the lease is minted through
`issueLeaseForPrincipal`, which resolves it again; a refusal inside the effect happens only when `users.yaml` or the
plan changed after the gate was consumed, and it spends the attempt. Under any other plan the lease names that user
when they resolve, and no one otherwise. Readiness item `lease.principal` shows this before anyone approves: READY
(`PRINCIPAL_NOT_REQUIRED`) when the plan requires no principal; otherwise WAITING (`PRINCIPAL_REQUIRED`, never
mandatory) with the rule as its next action, and BLOCKED, mandatory, while no active `users.yaml` user holds the
workspace role OWNER or `users.yaml` does not read (`NO_ACTIVE_LOCAL_OWNER`, `USERS_UNREADABLE`) and a lease is still
to be minted this cycle, so neither approval is requested or approved for an effect no one could run; it does not refuse a
`DENY`, which mints nothing (on the completion gate the `DENY` revokes the staging lease). Once the production lease is
recorded it reads READY (`PRINCIPAL_EFFECTS_DONE`), never mandatory.
A vault that is already locked when `complete`, `POST …/releases` or a retry is sent is refused before anything is
consumed: readiness reads `signing.available` WAITING `VAULT_LOCKED` (409 `A4_NOT_READY`). A `DENY` on an unconsumed
completion gate revokes the staging lease of the release that gate binds; a decision on a consumed gate is refused
(`A4_GATE_STALE: consumed`) and revokes nothing. The revocation is signed with the vault's `revocation-list` key, even in
NOTARY mode, so such a `DENY` is refused with 423 `A4_VAULT_LOCKED` while the vault is locked and 409 `A4_KEY_REVOKED`
while that key is revoked, rather than recorded with the staging lease left live. If a revocation still fails after the `DENY` is recorded, the `DENY` stands and the answer is
409 `LEASE_REVOKE_FAILED` naming the lease ids, never a success (423 `A4_VAULT_LOCKED`, also naming them, when the vault
locked meanwhile, and on a replay sent while it is locked): sending the same request again (same
`clientRequestId`) retries the revocation, or the operator revokes the lease with `amc lease revoke`. The staging lease lasts 24 hours and a completion gate lasts at least a day after it is requested, so
the staging lease has expired before such a gate can.

Readiness at Activate: `ask_complete`, `understanding_confirmed`, `release_proposed`, `package.inputs`,
`package.transparency` (BLOCKED while the current release's package has no transparency entry), `deployment.same_host` (BLOCKED `DEPLOYMENT_NOT_SAME_HOST`, naming P2-40, unless this Studio runs under the chosen
target: v1 deploys by restarting it), `deployment.topology` (`TOPOLOGY_QUALIFIED_LOCALLY_ONLY` for Helm,
`TOPOLOGY_NOT_QUALIFIED` for Compose, each with `CI_QUALIFICATION_PENDING`) and
`deployment.image_pinned` (`IMAGE_TAG_ONLY`), both WAITING and never mandatory, `lease.scope` (`LEASE_STAGING_ONLY`
until the production lease), `lease.principal` (`PRINCIPAL_REQUIRED` under an identity-binding plan, see above), `deployment.amc_check` (`DEPLOYMENT_UNCHECKED`) and `monitoring.source`
(`MONITOR_NO_SOURCE`). `signing.notary_route` names both routes as `A4_RECORD:<route>` and `A4_PACKAGE:<route>`. In
NOTARY mode, with the default `denyLocalVaultSigningIfNotaryEnabled: true`, both kinds route to the notary. The
`requireNotaryFor` default (which now lists `A4_PACKAGE`) applies only to a `trust.yaml` that omits the field. An
operator whose `trust.yaml` lists `requireNotaryFor` explicitly and sets that flag to `false` adds `A4_PACKAGE` to the
list and re-signs the file. Expect one notary call for every gate decision. With AMC's own notary, also add
`A4_RECORD` and `A4_PACKAGE` to the notary config's `allowedSignKinds`: its default list names neither, and it refuses
a kind it does not list, which A4 reports as `NOTARY_UNREACHABLE`.

## Activate: deployment, AMC's check, rollback and the lifecycle bridge

The package also carries the prepared deployment under `deploy/`: the Compose overlay
`docker-compose.a4-<releaseId>.yml` or the Helm values overlay `values.a4-<releaseId>.yaml`, and `deploy/plan.json` with
the steps (pre-flight `amc doctor --strict --json`, deploy, verification, rollback), the receipt form and the gaps. The plan
is signed `a4-deployment-plan`. `GET …/releases/:rid` shows its steps only while that signature verifies and the
verified package manifest lists the plan's digest (`plan: null` with the reason otherwise). AMC never runs these commands. Both targets are recordable in v1.
Decision D-03 (option C, 2026-10-11) keeps all four topologies documented (Helm, Compose, Railway and Vercel), and A4 v1
prepares Compose and Helm only (D-18). Neither is qualified in CI yet: Helm passed its qualification checks locally only
(kind on macOS arm64, 2026-10-11; `TOPOLOGY_QUALIFIED_LOCALLY_ONLY`), Compose is documented but not qualified
(`TOPOLOGY_NOT_QUALIFIED`), and Railway and Vercel stay documented but unqualified. The image is pinned by tag
(`IMAGE_TAG_ONLY`): the bootstrap report records no digest of the image the Studio runs, so the Helm overlay leaves the
chart's `image.digest` unset. The overlay, the plan's `topology` and `gaps` and the package README state both. Both are
WAITING items. The Compose overlay sets `AMC_CONTROL_CHECKPOINT_DIR` on its own named volume outside the
workspace. Since chart 0.4.1 the Helm ConfigMap sets it under `amcHomeState.mountPath`. Check that the state volume
persists across restarts. The Compose overlay mounts the lease token as an operator-supplied secret file.
With Helm the operator creates a separate secret for the gateway client. The chart does not mount it.

**Before a Helm upgrade**, check the existing release, namespace, chart version and saved values.
New plans use `helm upgrade` with `--reuse-values`. The prepared overlay sets only the tag, keeping the configured registry
and repository. In these plans `image.referenceScope: chart-default` identifies the reference for the default repository.
An existing `image.digest` takes precedence over the tag. Confirm the effective image and expected monitor fingerprint.
Check for a new Studio pod. A new Helm revision can leave the pod unchanged. In that case arrange an approved restart.
Verify the running image and record the observed restart time before reporting success.
A4 is on by default. A Studio with `AMC_A4_PREVIEW=0` cannot record the receipt. Respect the operator’s decision.

**Earlier Helm plans** can omit `--reuse-values`, replace the configured image repository, recommend forcing A4 on and describe an older chart.
Studio marks those deployment steps for review and hides their copy buttons. It preserves the original signed files.
Check the release and chart with the operator before using any old command.

The package includes `update-policy.yaml` and its signature (`A4_PACKAGE`). Enforcement remains open (P2-34).

`POST …/releases/:rid/deployments` (owner, owner mode) records the operator's receipt
(`amc.a4-deployment-receipt/v1`, signed `a4-deployment-receipt`, `self_reported`): `kind` (`deploy`, or `rollback` after
a rollback), `environment`, `target`, `packageDigest`, `imageDigest`, `overlayDigest`, `restartedAt` (operator-stated),
`helmRevision` (a Helm target only), `leaseIds`, `destinationRef` and `operatorStated.status`. It lists what changed and
nothing more. It is refused with `DEPLOYMENT_NOT_SAME_HOST` (naming P2-40) unless this Studio runs under the target, and
with `PACKAGE_DIGEST_MISMATCH`, `LEASE_NOT_OF_RELEASE` (a staging receipt names the staging lease, a production receipt the
production lease), `DESTINATION_MISMATCH` (a deploy receipt names another destination than the release was packaged for)
or `TARGET_MISMATCH`. A production deploy receipt is also refused `ROLLBACK_TARGET_ROLLED_BACK` once the release's
recorded rollback target was rolled back, and `ROLLBACK_TARGET_ROLLBACK_PENDING` while a production rollback of that
target has started and is not recorded (see Rollback below). No lease is issued and no runtime run is created. A succeeded production receipt
moves the project's `deployedReleaseId`; a succeeded production rollback row moves it to the release rolled back to. A
rollback row records the one rollback the approvers approved, found in any cycle (a reopen or tune recorded after the
rollback leaves its row recordable): it names that rollback's environment (`ROLLBACK_ENVIRONMENT_MISMATCH` otherwise),
its `leaseIds` name only leases the release rolled back to minted (in any cycle), and it is refused once a succeeded row
of that rollback is recorded (`ROLLBACK_ROW_RECORDED`). A production rollback row is also refused once the release it
rolled back to was itself rolled back (`ROLLBACK_TARGET_ROLLED_BACK`), and is `ROLLBACK_SUPERSEDED` once any succeeded production row (a deploy, or another release's rollback row) followed the
rollback, and unless the rolled-back release is the one production ran (read without that rollback), so it never moves
`deployedReleaseId` back past a later production row or to a rolled-back release. A staging row moves nothing, so
production rows never refuse it, and neither does a later rollback of the release it rolled back to. Whoever
records a deploy receipt counts as a builder of the revision: the deployment approval rests on their statement, so they
cannot approve it (`builder_not_completion_approver`) and are among its excluded keys.

`POST …/releases/:rid/verify { environment }` (owner, owner mode) is AMC's own check of the newest receipt's
`destinationRef`. It sends no credential, and a body naming a URL is 400. A receipt whose destination is not the one the
release was packaged for (its own revision's proposal, which the signed `deploy/plan.json` records; never a later
revision's answers) fails at once (`DESTINATION_MISMATCH`). The host goes through `resolveAndCheck`: a destination that
resolves to a private, link-local or mapped address is refused (409 `VERIFY_EGRESS_REFUSED`, naming the address), and
nothing is recorded. AMC lists no private address, and no signed opt-in exists in v1. The connection is pinned to the
checked address. TLS verifies against the public CA list of Node and the store of the computer, any 3xx fails, and the check is bounded at 5 s and 256 KiB.
`/readyz` READY gives `reachable`; a 503, a redirect, a refused certificate or a mismatch gives `failed`. The image,
package and plan-head checks are `not_evaluated` ("AMC cannot yet confirm which build runs where it is deployed: the
destination offers no source of the release's digest that AMC can check"; reason code `KEY:P2-40`), so
`passed` is unreachable in v1. No probe turn runs. The row keeps the operator's `recorded_status` untouched and adds
`amc_check_status`, the resolved address, the response digest and a VerifierReportV1. The status text composes both
columns, for example "recorded: succeeded; AMC check: reachable, release identity not evaluated at the destination".

Rollback is its own effect gate. `POST …/releases/:rid/rollback/preview { environment }` (owner) previews it and opens
`a4.activate.rollback`, a DEPLOY engine request on the release's direction gate that approvers decide under A4's
separation of duties. Only the release running in the chosen environment rolls back: in production the newest one
with a succeeded production deploy that was not rolled back, in staging this cycle's release (409
`ROLLBACK_RELEASE_NOT_RUNNING` otherwise, so a release a later one superseded never restores an older snapshot). The
preview names the rollback target from the release record (the release that ran in production when this one was built,
never merely the previous release), its Enforce manifest, the leases, the prepared commands and whether a freeze comes first. A
recorded target that was itself rolled back since can never be restored, and its prepared commands would re-pin it, so
the preview then names no target: no Enforce manifest, Compose's base file as its one prepared command (it re-pins no
release) and no command on Helm (a Helm rollback re-pins whatever release its chosen revision deployed, and the revision
before this release's upgrade normally deployed the rolled-back target), only the revocations (and the freeze for a high
or critical risk tier), with a restore note naming the recorded target, saying it was rolled back and saying the same. Studio shows that note and marks the plan's own rollback steps superseded. The engine request binds
that preview, so its approvers see it. A target rolled back after the preview refuses the confirmation (409
`ROLLBACK_TARGET_ROLLED_BACK`); preview again. Such a release never reaches production, so only a staging preview names
no target: once its target was rolled back its deployment approval is BLOCKED, and its production lease and a production
deploy receipt are refused (`ROLLBACK_TARGET_ROLLED_BACK`, `deployment.receipt` below), and so they are while a
production rollback of its target has started and is not recorded (`ROLLBACK_TARGET_ROLLBACK_PENDING`: a release built
then names the same target, so that rollback is finished first, run again in production if it failed). A staging attempt
of the target's rollback does not bar the release. A production lease minted before the target's production rollback started is
revoked by it (step 4 below). `POST …/releases/:rid/rollback { environment, toReleaseId, confirmManifestId, reason }`
then confirms the exact ids the preview bound. The rollback is journaled like every A4 effect: `EFFECT_STARTED` (owner
pid and host, heartbeat) commits first, pinned to `expectedHeadSeq`, once the vault's `artifact-seal` and
`revocation-list` keys read (423 `A4_VAULT_LOCKED` while it is locked, 409 `A4_KEY_REVOKED` for a revoked one, before anything), on rows that still pass both preview refusals
above, and a second attempt while one runs is refused (`EFFECT_RUNNING`). So is a rollback while the deployment approval's production-lease effect runs, and that effect refuses
to mint (`RELEASE_ROLLED_BACK`) once a rollback of the release has started (any attempt, settled or not: a failed one may
already have consumed its grant and restored the Enforce snapshot), so no lease is minted beside a rollback. Then
it runs these steps:

1. The engine grant, consumed by this rollback's execution.
2. An incident freeze, first, for a high or critical risk tier.
3. `restoreEnforceResourceSnapshot({ apply: true, confirmManifestId })`.
4. Every lease of the release revoked, read again at this point: the preview's, a production lease minted after the
   preview, and any lease a failed attempt journaled. A production rollback also revokes the production lease of every
   release, in any cycle, whose recorded rollback target this release is, which can then never deploy to production. The
   receipt and `ROLLBACK` list them all.
5. The prepared operator commands answered.
6. A signed `a4-rollback-receipt` written, and `ROLLBACK` with `EFFECT_FINISHED` recorded in one transaction. The
   receipt states AMC's own steps (`amcSteps`: the restore receipt and the freeze; `leaseIdsRevoked`), and its
   `recordedStatus` is null: the operator's statement of what they ran is their rollback row, never AMC's step outcome. The project
   holds when a freeze was raised.

A step that throws is `EFFECT_FAILED` with its code, and readiness names the rollback route to run it again. An attempt
whose outcome could not be written reads as lost (`PROCESS_LOST`). The next request settles it first, then re-runs the
steps on the grant this rollback's execution already consumed, whose quorum is not asked again (a grant another
execution consumed is refused `GRANT_ALREADY_USED`). Each attempt records the approver keys its quorum counted on
`EFFECT_STARTED`, and a confirmer among them is refused `SOD_VIOLATION`. The restore and the revocations are idempotent. Before it settles,
the rollback reads the lease journal again and revokes any lease minted after its first read. A replay of the request answers that attempt's outcome. A
rollback may run on a held or frozen project, and the operator's rollback row after it may be recorded there too. The lifecycle is never moved backwards. The project's
`deployedReleaseId` moves only when the operator records a production rollback row.

The lifecycle bridge runs after `RELEASE` and after the deployment approval's production lease. After `RELEASE` it moves
an agent still at development to testing (the Aspire charter gate, an executed non-stub validation and the brief's misuse
section), then testing → staging. After the production lease it moves staging → production. Each step advances only when
every control of the bridge table has a ref, and records each control's ref, claim kind, `satisfiedBy` and reason: the
release record keeps the release bridge's rows, and the deployment approval's effect record keeps the production
bridge's, which `GET …/releases/:rid` shows beside the production rows as they stand now. In v1 `rollback_plan_validated` and `operator_handoff_acknowledged` need a `passed` AMC check,
so the agent stays at staging (P2-40). `assurance_pack_passing` needs an assurance run artifact.
`monitoring_slo_enabled` stays not evaluated: the SLO report is process-wide and labels no agent, so a monitor ref's SLO
measurements are context, never this agent's SLO monitoring.

Readiness adds these items:

- `deployment.receipt`: the newest receipt recorded `succeeded`, its signed file resolving. It is bound with its id, so
  a later receipt stales an open deployment approval. Once this cycle's release is rolled back it is BLOCKED
  `RELEASE_ROLLED_BACK`, which stales an open deployment approval, and it reads BLOCKED `RELEASE_ROLLBACK_STARTED` once
  any attempt of its rollback has started (even one that failed), so the deployment approval is refused before it is
  consumed. A new `deploy` receipt for that release is refused with `RELEASE_ROLLED_BACK`, and so is its production lease,
  both already once a rollback attempt started. It is also BLOCKED `ROLLBACK_TARGET_ROLLED_BACK` (naming
  `ROLLBACK_TARGET:<id>`) once the release's recorded rollback target was rolled back, and BLOCKED
  `ROLLBACK_TARGET_ROLLBACK_PENDING` (naming the target and the route that runs its rollback again) while a production
  rollback of that target has started and is not recorded: the release could never restore it, so the production-lease
  effect and a production deploy receipt refuse it with the same code. Reopen or tune Activate to release again, once a
  pending rollback of the target is recorded (a release built before that names the same target).
- `deployment.amc_check`: bound to the receipt and its newest check (`CHECK:none` before one). A later check stales the
  approval. It is BLOCKED while the release's newest check `failed`: a newer receipt alone does not clear it, only a
  later check that does not fail. It is WAITING `DEPLOYMENT_UNCHECKED` or `DEPLOYMENT_IDENTITY_NOT_EVALUATED` otherwise,
  and from Review on, once it names a receipt, an owner may acknowledge either WAITING form (before that the
  acknowledgement could never count, so it is refused `A4_NOT_ACKNOWLEDGEABLE`). The acknowledgement records the receipt and check ids it saw and
  counts only while the item names the same ones, so it never carries over to a new receipt or check.
- `backup.include_paths` (not mandatory): WAITING until the signed ops policy backs up `a4-releases/` and
  `a4-projects/`. Fix it before proposing, because the release binds the signed ops policy.
- `lifecycle.production_controls` (not mandatory): names the controls that keep the agent at staging.
- `regulatory_sources_status` (D-21's regulated-production rule): on a regulated project it stays WAITING
  `EXPERT_REVIEW_PENDING` (`KEY:D-08`), mandatory from Review on and bound, until an owner acknowledges it at Activate
  before requesting the deployment approval. The acknowledgement counts on Activate's own revision only; one recorded at
  Adapt does not carry over, and one before Review is refused `A4_NOT_ACKNOWLEDGEABLE` (every earlier step records a
  new revision). The production lease effect refuses a regulated release without it (`EXPERT_REVIEW_PENDING`)
  and records it; `GET …/releases/:rid` shows it as `expertReview`, and the Activate conformance statement lists it. An
  unregulated project reads READY `NOT_REGULATED`.

## Activate: review, monitoring and value

Review at Activate (`POST …/stages/activate/review`, after `RELEASE`) reviews results; it approves nothing. It records:

- The deployment rows in two columns, the production bridge as it stands and the remaining limitations, as a
  self-reported output.
- One monitor record of the release (`amc.a4-monitor/v1`, signed `a4-stage-output` under
  `a4-releases/<projectId>/monitors/<releaseId>/`), as a `monitor` ref beside the step. A4 wrote it, so the ref is lane
  implementation, `self_reported`, whatever its sources say. Each field is `{ value, source, trustTier, window }`, and each
  source has its own claim envelope from the eligibility service:
  - `slo`: the SLO state held by this process (`generateSloReport`). It is `self_reported` with evidence `incomplete`
    (in-memory measurements, unsigned). The report covers the whole Studio process and labels no agent, so it cannot be
    scoped to this project, and the record is served to every project viewer. The record therefore keeps only
    `sloSummary` (scope `process_wide`, not scoped to this agent: the measurement count, the window, the report's sha256
    and `overallStatus`) and the field `alertCounts` (the alerts already emitted, counted by severity). The report's
    metrics, definitions, violations, alert bodies and cost-of-trust and ROI figures are never copied.
  - `actionJournal`: the agent's open `outcome_unknown` executions, and its executions started since the release's
    succeeded deploy receipt was recorded (that window is on the field), outside A4's own probe sessions, at the newest
    such row's own tier.
  - `approvals`: the counted approvals of the release and deployment approvals (human statements).
  - `freeze`: the freeze and its incidents.
  - `amcCheck`: AMC's newest check of the release's destination.
  - `runtime` and `backup`: always `source_unavailable` in v1, with `value: null`.

  `evaluateSloAlerts` is not called, because it advances the process's shared alert state; the record counts the alerts
  already emitted by severity. The record's `killSwitch` field states the hold rule: an active P2-26 kill switch that covers the agent holds the
  project, naming the kill and its incident id, until it is released and an owner resumes (P2-34). Only a source that observed the deployed
  agent counts toward `monitoring.source`, and nothing does before the release's bound deploy receipt is recorded
  `succeeded`. After it, a source counts when it is an execution in the action journal started since that receipt (at
  its row's own tier; a row of A4's own probe session has none), or AMC's check of that receipt that connected and found
  the destination reachable. A failed or unconnected check, A4's own approvals, the freeze reading and the process-wide
  SLO report (it labels no agent and is not limited to the time since that receipt) are context and never count, so a
  record with neither leaves the item WAITING `MONITOR_NO_SOURCE`. Each
  source envelope carries the project's regulated flag.

Once the review step has committed (never on a replay or a refusal), Review runs `createValueReport` once for the agent.
Then one transition by `amc-runtime` records:

- One `amc.a4-value-claim/v1` per KPI of the agent's value contract (signed `a4-stage-output`, with an `A4_RECORD`
  envelope; a `value_claim` ref, `self_reported`).
- The action journal's newest row of this agent since the deploy receipt, when that source counted, as its own
  `ledger_event` ref, whose lane derives from that row.

`GET …/value` never runs the report and never appends a value event. A missing value contract records no claim
(`VALUE_CONTRACT_MISSING`), and the review still stands.

A value claim keeps four lanes side by side:

- recommended: the contract's `minGood` bound.
- implemented: the value contract, only when its signature verifies; `none` otherwise.
- observed: the value snapshot's number, only while every ledger ref behind it resolves to a row of this agent and none
  dangles. A value event with no ledger ref, or a ref past the 256th, counts as dangling. A dangling ref makes the value
  `null` and is counted, never dropped. AMC checks that the rows resolve, not that the number recomputes from them.
- independently reviewed: `not_evaluated` (`ATTESTATION_SCOPE_EXCLUDES_KPI`) until an admitted external record names
  the KPI and its window (P2-24, P3-21).

`GET …/value` resolves every claim's refs again on each read. It also lists the members' other objectives
(self-reported, not evaluated), the ROI worksheet (P3-20's `V = (h_before − h_after) × r + n_prevented × c_finding − (p + i + m)`, each input a
low-to-high range with its source and V a range, self-reported; Activate answers only `m`, as the cost cap
`budgetCostUsdPerDay` × 365, so it reads `not_evaluated` and names each missing input as `ROI_INPUT_MISSING:<term>` until
the partner inputs are collected) and the PMF hypotheses, each
shown predicted, observed (the row's value, lane observed only while its ref resolves there) and verdict
(self-reported). A hypothesis leaves `proposed` only through `POST …/hypotheses/:id/observe`. `GET …/monitor` returns the
newest monitor record of the current release while its signed file resolves.

Readiness and the bridge read the monitor record only while its file resolves:

- `monitoring.source` is READY when the newest monitor ref of the current release has a source with a value. It is
  WAITING `MONITOR_NO_SOURCE` before Review, and BLOCKED `MONITOR_REF_UNRESOLVED` when the signed record is missing or
  changed.
- `monitoring_slo_enabled` stays not evaluated while the SLO report labels no agent: a monitor ref's SLO measurements
  are process-wide context.
  `GET …/releases/:rid` shows the production bridge rows as they stand now, beside the rows recorded at release.
- `release_effect` and `rollback_effect` (governance, not mandatory) name the open engine request of the release and
  of the rollback, so the Studio cards can decide them bound to their digests.

The Studio cards on the Activate page:

- Release: the draft, the release request and the release, the deployment approval, and each lease token shown once
  in that page only. The generic Complete button does not complete Activate, because it would drop the token.
- The release record: the eight-surface table, the lifecycle provenance and the package file list.
- The prepared plan, with a copy button for each command (the lease secret is a placeholder), the receipt form for
  either target, and AMC's check beside the operator's status. Once the release's recorded rollback target was rolled
  back (`rollbackTargetRolledBack` on `GET …/releases/:rid`), the plan's rollback steps read superseded, without copy
  buttons: the rollback preview says what runs instead (Compose's base file; no Helm command).
- The rollback preview, with its restore note, and its confirmation.
- The monitor tiles.
- The four-column value table and the hypotheses, with the observe form.

The release, value and monitor views are read when you press Load, never on render.

## Running agents: governance, envelopes, the kill switch and retention floors

A4 consumes P2-23's governed lifecycle and P2-26's regulatory runtime (P2-34); it changes neither engine.

- **Runtime changes.** A deployed project at Activate consumes the change records the runtime wrote since its release
  last settled (a later `TUNE`, `REOPEN`, `RELEASE`, deployment or rollback row), once, as `amc-runtime`, before the next
  write on the project. A change P2-23 recorded as passed (inside a P2-26 change envelope, or no mandatory control
  invalidated) is a `TUNE` from the deployed release, at Assemble or Adapt as an owner's tune would derive it, without
  reopening Adapt. A change P2-23 left open (a mandatory invalidated control, or a change outside the envelope, which
  P2-23 suspends) is a `REOPEN` to Adapt followed by that `TUNE`. An overdue scheduled review is a `TUNE` only. For an
  agent P2-23 does not govern, P2-26's envelope rows say the same: an applied envelope is covered, a required
  reassessment is not. Both rows carry `automatic: true` and the runtime refs. A held project, or one already being
  tuned, keeps the changes waiting.
- **Kill switch.** An active kill switch that covers the agent (workspace, agent or action-class scope) is a freeze, so
  the project is held automatically on the freeze path, naming the kill and its incident. `RESUME` is refused until the
  kill is released and then needs an owner. Break-glass never lifts an A4 hold: A4 does not read break-glass records.
- **Retention floors.** Adapt's readiness item `memory_policy_retention_floor` compares the memory policy's retention
  (`memoryRetentionDays`) with P2-26's largest `logs` minimum for the active plan's regimes. Below it the item is
  BLOCKED; a plan that cannot be read leaves it NOT_EVALUATED. The rules are experimental until the D-08 experts review
  them.
- **Version manifest.** The package embeds P2-23's `AgentVersionManifest` under `versionManifest` (the approval-bound
  manifest, else the one observed at the agent's last session open) with the `manifestDigest` P2-23's signed row
  carries; a digest that does not match refuses the release. An agent P2-23 does not govern is `not_governed`.
- **Activation and retirement.** The deployment approval's effect moves an `approved` agent to `active` in P2-23 before
  the production lease, its note naming the gate and its `binding_digest`: one human decision, two records. Any state
  but `approved` or `active` refuses the effect. `RETIRE` of a deployed project retires the agent through P2-23 first
  (leases revoked, open `outcome_unknown` receipts refused without the owner's acceptance note), then records `RETIRE`
  naming that row.

## Deployment boundary

AMC prepares deployment plans and records what the operator says happened; it never deploys, never holds deployment
credentials and never merges the operator's statement with its own check. A deployment row has two columns:
`recorded_status` (the operator's statement, `self_reported`) and `amc_check_status` (`not_evaluated`, `reachable`,
`passed` or `failed`; AMC's own probe). In v1 the deployment is a same-host restart of the hosted Studio that built the
agent, from a pinned image (D-18); the first real deployment target is P2-40. The only outbound connection A4 makes is
the owner's token-less check of a receipt's destination. "Verified" is reserved for the independently reviewed lane.

## Private text and erasure

Free text that may carry personal data (personal context, brief free text, comment bodies) is not stored in the ledger.
It goes to the project's encrypted blob store under `a4-projects/<projectId>/private/`, sealed to a per-project key; the
ledger keeps a salted hash and the ciphertext's hash. Pasted text is retained until the project's key is destroyed, and
destruction is effective only after every backup, WORM segment or mirror older than it has been rotated out. Back up
`a4-projects/` and `a4-releases/` with the workspace: a restore without them orphans every blob reference in the chain.

**Before you rely on a backup**, restore a copy in a separate test workspace. Check that you can open a private draft and the matching release. Keep the vault passphrase separate from the backup password. You need both.

Fresh installs include `.amc`, `a4-projects` and `a4-releases` in the encrypted backup policy. If either A4 folder was already on disk at the first setup, AMC leaves both out until the owner reviews them. When you repeat `amc ops init`, AMC keeps the inclusion and exclusion lists from a valid signed policy. If you changed other settings too, it leaves the whole file as it is and ends with 1. Edit the file and run `amc ops sign` instead. A backup captures only the paths in the signed selection. A folder exclusion also covers its contents. For example, `/a4-projects`, `a4-projects/` and `./a4-projects` all exclude the same folder. Keep inclusion paths relative to the workspace.

The normal encrypted SQLite backup can carry signed A4 releases and their resource copies. AMC checks the associated manifest before treating a copy as part of its source workspace. The optional protected-ledger backup profile still refuses populated A4 tables. Keep that restriction in mind when choosing your storage settings.

For an older workspace, the owner can check the two directories, add them alongside `.amc` in `opsPolicy.backups.includePaths` in `.amc/ops-policy.yaml` and review `excludePaths`. Keep any exclusions the organization requires. Check the vault, keys, ledger, project files and releases. Run `amc ops sign` and `amc ops verify` from the workspace. Rerun **Understand** in Activate before proposing a release. A4 checks the signed folder selection at that step. It cannot tell you if a backup was taken or whether it will restore. Follow the [recovery guide](deploy/reference/BACKUP_RESTORE.md) to rehearse a restore with the corresponding checkpoints.

A WORM export (src/ops/retention/wormSideTables.ts) and the Postgres mirror carry ledger rows
only, never `a4-projects/`. Since P2-42 that directory also holds Adapt's derived parts (`derived/<sha256>.json`), so a
restore of the ledger alone (a database backup, a WORM restore, a Postgres failover to a host without the workspace
files) leaves every Adapt revision of a project unreadable: each route that loads it answers `409 A4_INTEGRITY_FAILED`.
To restore: put back `a4-projects/` from an `amc backup` archive whose policy listed it (or any copy of the workspace
files), then run `amc verify all` or `GET …/verify`. Each part still missing is named `A4_DERIVED_MISSING: <kind>
<sha256>`; the files are content-addressed, so any copy with that name and those bytes heals it, and a copy with other
bytes is refused (`A4_DERIVED_MISMATCH`).

**Erasure.** A project owner erases the private text with `POST /api/v1/a4/projects/:id/private/erase` (body `reason`,
`expectedHeadSeq`, `clientRequestId`; owner mode). AMC destroys the project's key: a tombstone first, then the vault wrap
secret and `key.enc`. Every `private/*.enc` blob stays on disk and becomes unreadable (`GET .../comments` answers
`reasonCode: PROJECT_KEY_DESTROYED`), and no new private text is accepted. The destruction runs inside the P2-01 deletion
gate (executor `a4-private-erase`, target `blobs`): an acknowledged `DELETION_ALLOWED` audit row comes first, and a legal
hold or an unreadable hold registry refuses it with 409 `DELETION_DENIED` before anything is destroyed. The action is
recorded as an `ERASED` transition. The inline rows keep their salted hashes, so the chain still verifies. A hold, a
freeze or retirement does not block erasure; read-only mode does. Erasure is effective only once every backup, WORM
segment and mirror older than it has been rotated out: each still holds the key file and the vault envelope with the
wrap secret. The `ERASED` record states this in its `effective` field.

**Deletion.** `scripts/deletion-executors.json` lists `a4-projects/` and `a4-releases/` as never deleted. AMC removes no
file there except the erasure above and a failed release attempt's own outputs that no `RELEASE` names. Any future A4
cleanup must go through `assertDeletionAllowed` or `withDeletionGate`.

**Ledger backends.** A4 keeps its `a4_*` tables, and the action journal its `action_*` tables, in the SQLite ledger. On
a workspace pinned to the Postgres session store (P2-09d) every A4 commit writes its project's rows through to Postgres,
inside the SQLite transaction and committed before it, so a Postgres write that cannot commit leaves no A4 transition
(503 `LEDGER_MIRROR_UNAVAILABLE`). Each write is logged in a hash-chained mirror log under a head the workspace signs.
Before every write, `snapshot` reads, `amc a4 verify` and readiness's integrity item check the project's Postgres rows
against that log, against the SQLite rows and against the signed head; divergence, rows changed outside AMC and a log
cut back below the signed head are refused with `LEDGER_MIRROR_DIVERGED`. An unreachable mirror, or a project Postgres
has never held (`LEDGER_MIRROR_BEHIND`, healed by its next write), fails verification but not reads. `amc evidence-stores migrate --to postgres` carries existing A4 rows and compares them row by row. A WORM
export (P2-09b) carries A4's audit rows in its retention segments and every side-table row in a signed side-table
segment, so a WORM restore covers A4 state. Details: [EVIDENCE_STORAGE.md](EVIDENCE_STORAGE.md).
`LEDGER_BACKEND_INCOMPLETE` remains for one case: a later `a4_*` or `action_*` table the ledger holds that the Postgres
mirror does not declare. Then every A4 write is refused with 503 `LEDGER_BACKEND_INCOMPLETE`, readiness lists
`store.ledger_backend` BLOCKED with one `NOT_MIRRORED:<table>` code per missing table, and the Adapt context probe gives
the same refusal. Reads still work. Behaviour against a real Postgres is the pending drill in
`docs/runbooks/POSTGRES_FAILOVER.md`.

**Ledger encryption.** With `ledgerEncryptionEnabled`, each transition's audit row stores its payload as ciphertext.
The store and `verifyA4Chain` open it through the ledger cipher and compare it with the transition body. Where the key
is out of reach (a locked vault, an unreachable provider, or a verifier with no ledger key), the ciphertext stands on
the signed row: the row hash covers it, and its `payload_sha256` is the body digest. A row encrypted after it was hashed
(`amc evidence-stores encrypt`) needs the key to verify in place.

**Signing algorithms.** A4 envelopes and A4-signed digests verify only under a key whose algorithm the workspace's P2-08
policy allows (`keys.algorithmPolicy.allowed` in `.amc/amc.config.yaml`; `ed25519` and `ecdsa-p256-sha256` by default).
An envelope signed by a refused algorithm fails integrity with `A4_ENVELOPE_ALGORITHM_REFUSED`. An offline verifier
applies the default policy.

**Data classes.** Every native session, build sessions included, is wrapped by P2-02's redacting session. It redacts
before commit once the workspace opts in. Adapt's Propose records `dataClassesEnforcement`: `enforced at redaction`
when the workspace has opted in and its processor registry verifies, otherwise `none`. The Data handling card shows that
value. Redaction is P2-02's experimental, heuristic detector set. It is not de-identification, and it does not enforce
residency or retention.

## Exports and verification

- **Verify in place.** `GET /api/v1/a4/projects/:id/verify` returns a `VerifierReportV1` under the server operator's
  trust list. It takes no query parameter and no body: `?trustList=` is 400 `QUERY_INVALID`, and any trust a request
  names is refused. The report is the same for every reader allowed to see it: a workspace OWNER or AUDITOR, the admin
  token, or a member shown by member rows that verify. When the member rows themselves fail, any other reader gets
  `409 A4_INTEGRITY_FAILED` with the fixed BLOCKED detail. `amc verify all` runs the same check
  (`a4-projects`) for every project.
- **Export.** Unless `AMC_A4_PREVIEW=0`, `amc bundle export` adds each A4 project of the run's agent to the `.amcbundle`
  as an `amc.a4-record/v1` file, `a4/<projectId>.json`: the project rows as stored and the ledger rows they name.
  `a4/index.json` names each project's head and `containsSyntheticExamples`, and the signed manifest lists every file.
  The records are plaintext: the structured brief is included so that a verifier can recompute every digest without a
  key. Keep the bundle under the operator's control. `a4/index.json` says so in `plaintext.note`. Its
  `protectedDataFindings` counts P2-02 detector matches in the exported rows by class; they are reported, not rewritten.
  A credential match refuses the export with 409 `A4_BUNDLE_REFUSED`. Every payload decrypted for the export is scanned
  too. The project's own audit rows may have been encrypted after they were hashed. Those rows are exported as their
  plaintext, decrypted under the operator's key, and `plaintext.decryptedLedgerRows` counts them. Their payload is the
  transition body the record already carries. Without the key the export is refused with 503 `A4_EXPORT_KEY_UNAVAILABLE`.
  Other evidence that an evidence ref names may also have been encrypted after it was hashed. That evidence is never
  decrypted into an export. It would verify only with the key, so the export is refused with 409
  `A4_EXPORT_REF_ENCRYPTED`. Rows written under encryption are exported as stored. The record files are written
  owner-only (0600).
  A project is the agent's by the receipt signed for its first audit row, never by the head row's editable `agent_id`.
  Each project's chain is verified whole before it is exported. A project that does not verify, has lost its head row,
  or names two agents refuses the export with `A4_INTEGRITY_FAILED`. Only the store writes in the `a4-` session
  namespace (any other writer is refused with `A4_SESSION_RESERVED`), and only its rows there name a project. A project no signed receipt attributes is verified
  as well, so it too refuses the export unless it verifies. The bundle's own ledger is unchanged by the slice.
  `amc certify` builds its internal bundle the same way, so with the flag set such a project also refuses
  certification (`A4_INTEGRITY_FAILED`); the certificate itself copies none of the A4 records.
- **Verify offline.** `verifyA4Bundle` (`src/a4/a4Verify.ts`) checks a bundle or an `amc.a4-record/v1` JSON export
  without AMC's keys: every digest recomputes from the exported bytes, and keys count only when the caller's pinned
  trust list admits them. An export carries the rows as stored, so an Adapt row's derived parts are there as their sha256
  ref; the report warns `DERIVED_BOUND_BY_DIGEST` with the count (the files stay under the workspace's
  `a4-projects/<projectId>/derived/`, which `verifyA4Chain` checks in place). Run it with `amc a4 verify <file> --trust-list <file>` (exit 0 trusted, 1 failed, 2
  integrity-only once every allow flag that applies is given: `--allow-unpinned` when a signing key is on no trust list you
  named, and `--allow-unanchored` when the ledger is unanchored. A fresh workspace needs both; with one missing the exit is 1,
  and the command names the missing flag). With no trust list the report states integrity only. A bundle exported while Studio ran carries the gateway's open session: export prints `open sessions: <n>`, and when the manifest verifies under an admitted signer the bundle's ledger is verified as of its signed export time, so the report lists the session as open under `warnings`, never as a missing seal (otherwise the real time applies). In a bundle, a record whose `CREATED` body or signed
  seq-0 receipt names another agent than the manifest's fails scope (`A4_SCOPE_AGENT`). Seven normative fixtures,
  with their expected verdicts, are in `tests/fixtures/contracts/a4-record/`.
- **Binder slice.** `buildA4BinderSlice` (`src/a4/a4Binder.ts`) writes a project's revisions, gates, transitions,
  evidence refs and verifier summary under `.amc/audit/binders/exports/` only: digests, statuses and hashed principals,
  never specification text, comment bodies or decision reasons. Only ledger row ids are kept as they are; every other
  ref id (a file name, a receipt or external id) is hashed with its kind. P2-02's detectors then run over every string,
  and each match is replaced by its hash. A credential match refuses the slice. The slice is then scanned for personal
  data and key material, staged, signed and moved into place, so a refused slice leaves nothing behind. It is a library
  function for now, absent under `AMC_A4_PREVIEW=0` (404 `A4_PREVIEW_DISABLED`): no route or command serves it yet.

## The `amc a4` command line

`amc a4` (P1-65) runs the same routes as the API, in process: the same body schemas, refusals, gate functions,
separation of duties, quorum, request deduplication, audits and effects. Under `AMC_A4_PREVIEW=0` every command is
refused with `A4_PREVIEW_DISABLED` and exit code 1. `amc a4 new "<job>" --name <name>` makes a project. Its other
questions are answered and its stages are built in Studio; the command line reads projects, decides gates, completes them and
runs the release, deployment and rollback steps.

- **Who acts.** Writes need `--session-token-file`, the file `amc approvals login` wrote: a regular, private (0600)
  file, never a symbolic link. Its user is re-read from the signed `users.yaml` and recorded with admission
  `native_login_token` and identity check `users_yaml`. A user who is no longer ACTIVE is refused, and so is a token
  holding a role `users.yaml` no longer grants. `--username`, `--roles` and `--user-id` are refused. Reads without a
  token answer as the admin token does: every project, reads only. Writes are refused while the workspace is read-only,
  and `amc mode agent` blocks the owner-gated commands.
- **Reading.** `amc a4 list`, `amc a4 show <projectId>` and `amc a4 readiness <projectId> [--stage <stage>]` print the
  API's answer with its claim label (`--json` adds `claimKind`, `statusDimensions` and `claimLabel`). `amc a4 guide
  [projectId]` prints the stage model, the project's next action and, for every open gate, the decision command with
  the gate's pins. Text output prints a control character in a name, reason or refusal as `\uXXXX`, so a project
  name cannot print a line beside the claim label; the API refuses a project name that holds one.
- **Deciding.** `amc a4 approve|deny|request-changes --gate <id> --reason <text> --expect-binding-digest <sha256>
  --expect-gate-seq <n>` binds the decision to the gate you reviewed. Approve and deny also take
  `--expect-readiness-digest`.
- **Progressing.** `amc a4 complete`, `hold`, `resume`, `reopen`, `tune`, `retire`, `members` and `gate-policy` take
  `--expect-head-seq`, the head you reviewed. `amc a4 release` consumes Activate's release approval and prints the
  staging lease token once. `amc a4 deploy prepare` prints the signed plan; `deploy record --receipt <file>` records the
  operator's receipt (the plan's `receiptForm` body); `deploy verify` runs AMC's own check; `amc a4 rollback --preview`
  then `amc a4 rollback --reason …` rolls a release back. An effect left running finishes before the command returns,
  and one that fails exits 1. A retry with the same `--request-id` looks that attempt's outcome up on the chain and
  exits 1 too when the attempt failed or was lost.
- **Verifying and exporting.** `amc a4 verify <projectId|file>` checks a chain or an export under your own
  `--trust-list`, the only A4 surface where the caller names a trust list. `amc a4 export <projectId> --run <runId>
  --out <file>` is `amc bundle export` for the project's agent; `--out` must lie inside the workspace.

## Using the API directly

### Availability and interfaces

A4 Forge is a preview. Studio enables it by default. To disable the routes and Studio pages, start Studio with `AMC_A4_PREVIEW=0`. Set the same variable in the terminal to disable `amc a4` commands.

The [Node client](SDK.md) is `createA4Client`. The [five MCP tools](MCP_SERVER.md) support four reads and one self-reported comment. They cannot decide a gate, build, complete a stage or release the agent. Studio records a member’s text separately from the outputs it produces at each step. In Activate, Build creates the release through `POST …/releases`.

The design is in `docs/adr/013-a4-forge-spine.md`. See “A4 project record” in `spec/ACCEPTANCE_RULES.md` for verification rules.

### Routes

With A4 on (the default; not `AMC_A4_PREVIEW=0`) and a Studio session (`amc approvals login` or the Studio login), read the native CSRF token
from `GET /auth/me` (field `nativeCsrfToken`), then send on every call:

```text
Cookie: <the Studio session cookie>
Origin: <the Studio origin>
x-amc-native-intent: task-workspace-v1
x-amc-native-csrf: <nativeCsrfToken>
```

The `bootstrap-admin` token (`x-amc-admin-token`) reads A4 projects and never mutates them: `POST /api/v1/a4/projects`
with it is 403 `ADMIN_TOKEN_REFUSED`; a project needs a human session. Creating a project needs a signed workspace
approval policy; when it is missing the readiness item `approvals.policy_signed` names the fix:

```bash
amc policy approval init
```
