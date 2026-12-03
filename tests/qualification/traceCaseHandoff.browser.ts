/** Run with node --import tsx/esm tests/qualification/traceCaseHandoff.browser.ts and the Playwright Chromium install. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Locator, type Page } from "playwright";
import { addUser, createSession, initUsersConfig } from "../../src/auth/authApi.js";
import { traceCaseInbox } from "../../src/casebooks/traceCaseReview.js";
import { editDataset } from "../../src/eval/datasetRevisions.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../../src/leases/leaseCli.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
import { projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import { initWorkspace } from "../../src/workspace.js";

async function tabTo(page: Page, element: Locator) {
  for (let i = 0; i < 30; ++i) {
    if (await element.evaluate(e => e === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Expected keyboard target was unreachable");
}

const root = mkdtempSync(join(tmpdir(), "amc-review-handoff-"));
const workspace = join(root, "workspace");
process.env.AMC_VAULT_PASSPHRASE = "synthetic-review-handoff-only";
process.env.AMC_CONTROL_CHECKPOINT_DIR = join(root, "checkpoints");
process.env.AMC_HOME = join(root, "home");
let server: Awaited<ReturnType<typeof startStudioApiServer>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  const projectId = "support", agentId = "assistant", trace = "3".repeat(32), span = "4".repeat(16);
  initWorkspace({workspacePath:workspace, trustBoundaryMode:"isolated"});
  initUsersConfig({workspace, username:"workspace-owner", password:"fixture-bootstrap-secret"});
  const person = (username: string, role: "OPERATOR" | "APPROVER" | "OWNER") => {
    const user = addUser({workspace, username, password:"fixture-local-password", roles:[role]});
    const {token} = createSession({workspace, user});
    const path = join(root, username+".token");
    writeFileSync(path, token, {mode:0o600});
    return {token, path, id:user.userId};
  };
  const owner = person("owner","OWNER"), operator = person("operator","OPERATOR");
  const first = person("first","APPROVER"), second = person("second","APPROVER");
  await changeProjectTraceGrant(workspace,{action:"issue", subjectUserId:operator.id, projectId, agentId,
    expiresMs:Date.now()+300_000}, () => owner.id);
  const {revision} = editDataset(workspace,"support","new","create",() => {});
  ensureLeaseRevocationStore(workspace);
  const {token} = issueLeaseForCli({workspace,agentId,ttl:"10m",scopes:"hook:observe",
    routes:"/hooks/otlp/v1/traces,"+projectionLeaseRoute(projectId),models:"*",rpm:100,tpm:1});
  server = await startStudioApiServer({workspace,host:"127.0.0.1",port:0,token:"fixture-browser-admin"});
  const accepted = await fetch(server.url+"/v1/traces",{method:"POST",headers:{"content-type":"application/json","x-amc-lease":token},
    body:JSON.stringify({resourceSpans:[{scopeSpans:[{spans:[{name:"RAW_BROWSER_FIXTURE",traceId:trace,spanId:span,status:{code:2}}]}]}]})});
  assert.equal(accepted.status,200);
  browser = await chromium.launch();
  const context = await browser.newContext(), page = await context.newPage();
  await context.addCookies([{name:"amc_session",value:operator.token,url:server.url}]);
  await page.goto(server.url+"/trace-investigation?project=support&agent=assistant");
  await tabTo(page, page.getByRole("link",{name:span}));
  await page.keyboard.press("Enter");
  const summary = page.locator("summary");
  await summary.waitFor();
  await tabTo(page,summary);
  await page.keyboard.press("Enter");
  const field = page.getByRole("textbox",{name:"Draft command for this span"});
  await tabTo(page,field);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
  const command = await field.evaluate(e => {
    const t = e as HTMLTextAreaElement;
    return t.value.slice(t.selectionStart,t.selectionEnd);
  });
  assert.equal(command,await field.inputValue());
  assert.ok(command.startsWith("amc trace case draft"));
  assert.ok(!(await page.content()).includes("RAW_BROWSER_FIXTURE"));
  assert.ok(!command.includes(operator.token) && !command.includes(token));
  await tabTo(page,page.getByRole("link",{name:"Return to selected evidence"}));
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement?.id),"source-evidence");
  const prompt = join(root,"question with spaces.txt");
  writeFileSync(prompt,"How many days does the approved policy allow?\n",{mode:0o600});
  const cli = fileURLToPath(new URL("../../src/amc.ts",import.meta.url));
  const loader = createRequire(import.meta.url).resolve("tsx/esm");
  const env = {...process.env, DATASET:"support",REVISION:revision,PROMPT_FILE:prompt,FIRST_REVIEWER:first.id,
    SECOND_REVIEWER:second.id,OPERATOR_SESSION:operator.path,CLI_FILE:cli,NODE_EXE:process.execPath,TS_LOADER:loader};
  const invoke = () => execFileSync("/bin/sh",["-c",'amc() { "$NODE_EXE" --import "$TS_LOADER" "$CLI_FILE" "$@"; }\n'+command],
    {cwd:workspace,env,encoding:"utf8",timeout:60_000});
  const draft = JSON.parse(invoke());
  assert.equal(draft.created,true);
  assert.deepEqual(traceCaseInbox(workspace,first.path).items.map(r=>r.id),[draft.id]);
  assert.equal(JSON.parse(invoke()).created,false);
  await changeProjectTraceGrant(workspace,{action:"revoke",subjectUserId:operator.id,projectId,agentId},() => owner.id);
  assert.equal((await page.reload())?.status(),403);
  console.log("PASS Chromium keyboard span selection, scoped draft handoff, duplicate retry, reviewer inbox, restored focus and revocation.");
} finally {
  await browser?.close();
  await server?.close();
  rmSync(root,{recursive:true,force:true});
}
