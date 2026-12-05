import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { changeProjectTraceGrant } from "../src/watch/projectTraceGrants.js";
import { verifyTrackedSessionToken } from "../src/auth/authApi.js";
import { nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { buildAgentConfig, scaffoldAgent } from "../src/fleet/registry.js";
import { buildPromptPackForApi } from "../src/prompt/promptPackApi.js";
import { filePromptStageReview, requestPromptStageReview, pinPromptStage, promptStageHistory } from "../src/prompt/promptStages.js";
import { governanceFixture, cleanupGovernanceFixtures, loginAs, decideBound, OWNER, AUDITOR, AGENT } from "./governor/governanceFixture.js";

afterEach(cleanupGovernanceFixtures);

it("authorizes a signed Studio edit, replaces its prior section, promotes only the reviewed bytes and rolls back conditionally", async () => {
  const { workspace } = governanceFixture();
  scaffoldAgent(workspace, buildAgentConfig({ agentId: AGENT, agentName: "Support", role: "assistant", domain: "support",
    primaryTasks: ["support"], stakeholders: ["owner"], riskTier: "med", templateId: "openai", baseUrl: "http://127.0.0.1",
    routePrefix: "/openai", auth: { type: "bearer_env", env: "AMC_TEST_PROVIDER" } }));
  const operator = loginAs(workspace, "studio-prompt-operator", ["OPERATOR"]), reviewer = loginAs(workspace, "studio-prompt-reviewer", ["AUDITOR"]);
  const owner = loginAs(workspace, "studio-prompt-owner", ["OWNER"]);
  const scope = { projectId: "support", agentId: AGENT, subjectUserId: operator.userId };
  await changeProjectTraceGrant(workspace, { ...scope, action:"issue", expiresMs: Date.now() + 300000 }, () => owner.userId);
  const token = readFileSync(operator.tokenFile, "utf8").trim(), reviewerToken = readFileSync(reviewer.tokenFile, "utf8").trim();
  const proof = nativeCsrfTokenForSession(verifyTrackedSessionToken({ workspace, token }).payload!);
  const compiled = buildPromptPackForApi({ workspace, agentId: AGENT }), snapshot = basename(compiled.persisted.snapshotPath);
  const studio = await startStudioApiServer({ workspace, token:"stage-fixture-admin", host:"127.0.0.1", port:0 });
  const url = studio.url + "/prompt-stages?agent=" + AGENT + "&project=support&stage=canary";
  const mutation = (data: unknown, csrf=proof) => fetch(url, { method:"POST", headers: { "content-type":"application/json", "origin":studio.url,
    "x-amc-native-intent":"task-workspace-v1", "x-amc-native-csrf":csrf, cookie:"amc_session="+token }, body: JSON.stringify(data) });
  const ok = async (data: unknown) => {
    const result = await mutation(data); const body = await result.json();
    expect(result.status, JSON.stringify(body)).toBe(200); return body;
  };
  let browser: import("@playwright/test").Browser | undefined;
  try {
    expect((await fetch(url, { headers: {cookie:"amc_session="+reviewerToken} })).status).toBe(403);
    expect((await fetch(url.replace("project=support","project=other"), { headers: {cookie:"amc_session="+token} })).status).toBe(403);
    expect(await (await fetch(url, { headers:{cookie:"amc_session="+token} })).text()).toContain("Save signed revision");
    expect((await mutation({ action:"open", snapshot }, "wrong")).status).toBe(403);
    const original = await ok({action:"open", snapshot});
    expect(original.sha256).toBe(compiled.sha256);
    const edit = { action:"save", snapshot, parentSha256:original.sha256, instructions:"Explain the next support step." };
    expect((await mutation({...edit, parentSha256:"0".repeat(64)})).status).toBe(409);
    expect((await mutation({...edit, instructions:"Email me at private@example.org."})).status).toBe(422);
    if (process.env.AMC_QUALIFICATION_STAGE_BROWSER === "1") {
      const { chromium } = await import("@playwright/test");
      browser = await chromium.launch();
      const context = await browser.newContext();
      await context.addCookies([{name:"amc_session",value:token,url:studio.url}]);
      const page = await context.newPage();
      await page.goto(url);
      await page.getByLabel("Managed snapshot or stage event").fill(snapshot);
      await page.getByRole("button",{name:"Open revision"}).press("Enter");
      await page.getByRole("status").filter({hasText:"Opened verified revision"}).waitFor();
      await page.getByLabel("Operator instructions").fill(edit.instructions);
      await page.getByRole("button",{name:"Save signed revision"}).press("Enter");
      await page.getByRole("status").filter({hasText:"Saved signed revision"}).waitFor();
      await page.getByRole("button",{name:"Preview stage change"}).press("Enter");
      await page.getByRole("status").filter({hasText:"ready for independent review"}).waitFor();
      await page.getByRole("button",{name:"Apply approved change"}).press("Enter");
      await page.getByRole("status").filter({hasText:"approval of this exact stage transition is required"}).waitFor();
      await context.close();
    }
    const first = await ok(edit);
    expect(await ok(edit)).toEqual(first);
    const loaded = await ok({action:"open",snapshot:first.snapshot});
    expect(loaded.systemMessage).toBe(original.systemMessage + "\n\nOperator instructions\n" + edit.instructions);
    expect(readFileSync(compiled.persisted.latestPath)).toEqual(readFileSync(compiled.persisted.snapshotPath));
    const move = async (target: string, expected: string | null) => {
      const {subject, candidate, rollbackTo} = await ok({action:"prepare",target,expected});
      const request = {action:"apply",target,expected,subject:subject.sha256};
      expect((await mutation(request)).status).toBe(403);
      const handoff = await requestPromptStageReview(workspace,reviewer.tokenFile,{agent:AGENT,stage:"canary",expected,candidate,rollbackTo},operator.userId,"approved","Reviewed exact stage transition.");
      decideBound(workspace,handoff.approval,[OWNER,AUDITOR]); await filePromptStageReview(workspace,reviewer.tokenFile,handoff);
      expect((await mutation({...request,subject:"0".repeat(64)})).status).toBe(409);
      const result = await ok(request);
      expect((await mutation(request)).status).toBe(409);
      return result.event as string;
    };
    const event1 = await move(first.snapshot,null);
    const second = await ok({...edit,snapshot:"event:" + event1,parentSha256:first.sha256,instructions:"Confirm the return window."});
    const updated = await ok({action:"open",snapshot:second.snapshot});
    expect(updated.systemMessage).toBe(original.systemMessage + "\n\nOperator instructions\nConfirm the return window.");
    let endStream!: () => void, sawRequest!: () => void, sawClose!: () => void, requestBody = "";
    let received = new Promise<void>(resolve => { sawRequest=resolve; });
    const model = "managed-preview";
    let cloudDisabled = true, remoteAlias = false, chats = 0;
    const provider = createServer(async (req,res) => {
      const chunks=[]; for await (const data of req) chunks.push(Buffer.from(data));
      const payload=Buffer.concat(chunks).toString("utf8");
      if(req.url==="/api/status"){expect(payload).toBe("");res.end(JSON.stringify({cloud:{disabled:cloudDisabled}}));return;}
      if(req.url==="/api/show"){expect(JSON.parse(payload)).toEqual({model});
        res.end(JSON.stringify({details:{format:"gguf"},...(remoteAlias ? {remote_model:"other",remote_host:"https://upstream.invalid"}:{})}));return;}
      chats++; requestBody=payload;
      expect(req.url).toBe("/api/chat");
      res.setHeader("content-type","application/x-ndjson");
      const frame=(content:string,done:boolean)=>JSON.stringify({model,created_at:new Date().toISOString(),message:{role:"assistant",content},done,
        ...(done ? {done_reason:"stop",prompt_eval_count:20,eval_count:20} : {})})+"\n";
      res.write(frame("The local check is in progress. ".repeat(75),false));
      endStream=()=>res.end(frame("Complete.",true));
      res.once("close",()=>sawClose?.());
      sawRequest();
    });
    provider.listen(0,"127.0.0.1");await once(provider,"listening");
    const address=provider.address(); if (!address || typeof address==="string") throw Error("Expected a local test server.");
    vi.stubEnv("AMC_PROMPT_PREVIEW_LOCAL_PORT",String(address.port));vi.stubEnv("AMC_PROMPT_PREVIEW_LOCAL_MODEL",model);
    let event2: string;
    try {
      const start=(event:string,signal?:AbortSignal)=>fetch(url,{method:"POST",signal,headers:{"content-type":"application/json","origin":studio.url,
        "x-amc-native-intent":"task-workspace-v1","x-amc-native-csrf":proof,cookie:"amc_session="+token},
        body:JSON.stringify({action:"stream",event,prompt:"Explain this test.",maxTokens:64})});
      cloudDisabled=false;
      expect(await (await start(event1)).text()).toContain('"state":"failed"');
      expect(chats).toBe(0);
      cloudDisabled=true; remoteAlias=true;
      expect(await (await start(event1)).text()).toContain('"state":"failed"');
      expect(chats).toBe(0);
      remoteAlias=false;
      const response=await start(event1);
      expect(response.headers.get("content-type")).toContain("ndjson");
      const body=response.text();
      await Promise.race([received,body.then(text=>{ throw Error("Preview ended before local dispatch: "+text); })]);
      expect(JSON.parse(requestBody)).toMatchObject({model,options:{num_predict:64}});
      expect(JSON.parse(requestBody).messages[0].content).toBe(loaded.systemMessage);
      event2=await move(second.snapshot,event1);
      endStream();
      const frames=(await body).trim().split("\n").map(line=>JSON.parse(line));
      expect(frames[0].pin).toMatchObject({event:event1,packSha256:first.sha256});
      expect(frames.some(f=>f.kind==="text")).toBe(true);
      expect(frames.at(-1)).toMatchObject({kind:"result",state:"completed",event:event1,packSha256:first.sha256});
      expect((await start(event1)).status).toBe(409);
      received=new Promise(resolve=>{sawRequest=resolve;});
      const closed=new Promise<void>(resolve=>{sawClose=resolve;});
      if (browser) {
        const context=await browser.newContext();
        await context.addCookies([{name:"amc_session",value:token,url:studio.url}]);
        const page=await context.newPage();
        await page.goto(url);
        await page.getByText("Preview the current stage locally",{exact:true}).click();
        await page.getByLabel("Test prompt",{exact:true}).fill("Explain the updated stage.");
        await page.getByRole("button",{name:"Start local preview"}).press("Enter");
        await received;
        await page.getByRole("status").filter({hasText:"Streaming signed revision "+second.sha256}).waitFor();
        await page.getByRole("button",{name:"Stop preview"}).press("Enter");
        await page.getByRole("status").filter({hasText:"Local preview stopped."}).waitFor();
        await closed; await context.close();
      } else {
        const stop=new AbortController(), next=await start(event2,stop.signal);
        expect(next.ok).toBe(true);
        await received; stop.abort(); await closed;
      }
      expect(JSON.parse(requestBody).messages[0].content).toBe(updated.systemMessage);
    } finally {
      provider.closeAllConnections();
      await new Promise<void>(resolve=>provider.close(()=>resolve()));
    }
    await move("event:"+event1,event2);
    expect(pinPromptStage(workspace,operator.tokenFile,AGENT,"canary").systemMessage).toBe(loaded.systemMessage);
    expect(promptStageHistory(workspace,operator.tokenFile,AGENT,"canary")).toHaveLength(3);
    await changeProjectTraceGrant(workspace,{ ...scope,action:"revoke" },()=>owner.userId);
    expect((await mutation(edit)).status).toBe(403);
  } finally { await browser?.close(); await studio.close(); }
}, 120_000);
