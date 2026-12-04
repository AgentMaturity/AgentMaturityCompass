import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
import {initWorkspace} from "../src/workspace.js";
import {initUsersConfig, addUser, createSession, createTrackedSession, revokeSessionByToken, verifyTrackedSessionToken} from "../src/auth/authApi.js";
import {issueLeaseForCli, ensureLeaseRevocationStore} from "../src/leases/leaseCli.js";
import {startStudioApiServer} from "../src/studio/studioServer.js";
import {createProjectTraceReader} from "../src/sdk/projectTraceReader.js";
import {listProjectedSpans, projectionLeaseRoute} from "../src/watch/traceProjection.js";

describe("owner-bound trace HTTP and SDK reads", () => {
  let workspace: string;
  let api: Awaited<ReturnType<typeof startStudioApiServer>>;
  let owner = "", viewer = "", demo = "", agent = "";
  const adminToken = "trace-studio-test-admin";
  const agentId = "agent-test";
  const traceId = "44444444444444444444444444444444";
  const spanId = "4444444444444444";
  const cookie = (token: string) => "amc_session=" + token;
  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(),"amc-trace-studio-"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE","studio-trace-read-test-vault");
    initWorkspace({workspacePath:workspace, trustBoundaryMode:"isolated"});
    initUsersConfig({workspace,username:"owner",password:"owner-password"});
    owner = createSession({workspace,user:addUser({workspace,username:"trace-owner",password:"owner-test-password",roles:["OWNER"]})}).token;
    viewer = createSession({workspace,user:addUser({workspace,username:"reader",password:"viewer-test-password",roles:["VIEWER"]})}).token;
    demo = createTrackedSession({workspace,userId:"local-demo",username:"local-demo",roles:["OWNER"],authSource:"WORKSPACE_ROUTER"}).token;
    ensureLeaseRevocationStore(workspace);
    api = await startStudioApiServer({workspace,host:"127.0.0.1",port:0,token:adminToken});
    for (const project of ["primary","secondary"]) {
      agent = issueLeaseForCli({workspace,agentId,ttl:"10m",scopes:"hook:observe",routes:"/hooks/otlp/v1/traces,"+projectionLeaseRoute(project),
        models:"*",rpm:100,tpm:1}).token;
      const body = {resourceSpans:[{scopeSpans:[{spans:[{traceId,spanId,name:"SecretInFreeText",status:{code:2},attributes:[]}]}]}]};
      const resp = await fetch(api.url+"/v1/traces",{method:"POST",headers:{"content-type":"application/json","x-amc-lease":agent},body:JSON.stringify(body)});
      expect(resp.status).toBe(200);
    }
  });
  afterAll(async () => { if (api) await api.close(); rmSync(workspace,{recursive:true,force:true}); vi.unstubAllEnvs(); });

  it("agrees across SDK, local query and a shareable Studio source link while isolating identical IDs", async () => {
    const reader = createProjectTraceReader({baseUrl:api.url,sessionCookie:cookie(owner)});
    const scope = {agentId,projectId:"primary"};
    const local = listProjectedSpans(workspace,scope);
    const page = await reader.list(scope);
    expect(page).toEqual(local);
    expect(page.spans).toHaveLength(1);
    const source = page.spans[0]!;
    expect((await reader.open({...scope,eventId:source.eventId,leaseId:source.leaseId})).eventHash).toBe(source.eventHash);
    await expect(reader.open({...scope,projectId:"secondary",eventId:source.eventId,leaseId:source.leaseId})).rejects.toThrow(/404/);
    const h = {cookie:cookie(owner)};
    const browse = await fetch(api.url + "/trace-investigation?agent=agent-test&project=primary",{headers:h});
    expect(browse.headers.get("cache-control")).toMatch(/no-store/);
    const html = await browse.text();
    expect(html).toContain("Spans in arrival order");
    const match = html.match(/href="(\?[^"]*event=[^"]+)"/);
    expect(match).toBeTruthy();
    const details = await (await fetch(api.url + "/trace-investigation" + match![1]!.replaceAll("&amp;","&"),{headers:h})).text();
    expect(details).toContain(source.eventHash);
    expect(details).not.toContain("SecretInFreeText");
    expect((await fetch(api.url+"/trace-investigation?agent=agent-test&project=primary&cursor=expired",{headers:h})).status).toBe(400);
  });

  it("uses the same pinned metric and evidence for the dashboard, JSON, CLI and denied links",async () => {
    const {saveProjectMetric,sampleProjectMetric}=await import("../src/observability/projectTraceMetrics.js");
    const scope={agentId,projectId:"primary"};
    const definition = {...scope,schema:"amc.project-trace-metric/v1",name:"Error share",operation:"error_rate",groupBy:"kind",traffic:"all",windowMs:60000,minimum:1} as const;
    const revision=saveProjectMetric(workspace,definition),end=Date.now()+1;
    const request=(path:string,token=owner)=>fetch(api.url+path,{headers:{cookie:cookie(token)}});
    const q="?agent="+agentId+"&project=primary&revision="+revision+"&end="+end;
    const expected=sampleProjectMetric(workspace,definition,end);
    const json=await request("/api/v1/trace-projections/metric"+q);
    expect(json.status).toBe(200);
    expect(await json.json()).toEqual(expected);
    const html=await (await request("/trace-metrics"+q)).text();
    expect(html).toContain("Metric measurements");
    expect(html).toContain(expected.evidenceSha256);
    expect(html).toContain('value="1"');
    expect(await (await request("/trace-metrics?agent="+agentId+"&project=primary")).text()).toContain(revision);
    expect((await request("/trace-metrics"+q,viewer)).status).toBe(403);
    expect((await request("/api/v1/trace-projections/metric"+q.replace("primary","secondary"))).status).toBe(404);
  });
  it("reopens saved views with scoped authority and returns to the original filtered page and span", async () => {
    const {saveTraceInvestigation,traceInvestigationPath} = await import("../src/watch/traceInvestigation.js");
    const {changeProjectTraceGrant} = await import("../src/watch/projectTraceGrants.js");
    const scope = {agentId,projectId:"savedview"};
    const lease = issueLeaseForCli({workspace,agentId,ttl:"10m",scopes:"hook:observe",
      routes:"/hooks/otlp/v1/traces,"+projectionLeaseRoute(scope.projectId),models:"*",rpm:100,tpm:1});
    const spanIds = ["1","2","3"].map(n => n.repeat(16));
    const spans = spanIds.map((id,i) => ({traceId,spanId:id,parentSpanId:i ? spanIds[0] : undefined,
      name:"PRIVATE_NAME",status:{code:2},startTimeUnixNano:"1750000000000000000",
      attributes:[{key:"openinference.span.kind",value:{stringValue:"TOOL"}}]}));
    const ingest = await fetch(api.url+"/v1/traces",{method:"POST",headers:{"content-type":"application/json","x-amc-lease":lease.token},
      body:JSON.stringify({resourceSpans:[{scopeSpans:[{spans}]}]})});
    expect(ingest.status).toBe(200);
    const id = saveTraceInvestigation(workspace,"Support failures",{...scope,traceId,kind:"TOOL",status:"error",limit:1});
    const entry = new URL(traceInvestigationPath(scope,id),api.url+"/");
    const request = (url:URL, token=viewer) => fetch(url,{headers:{cookie:cookie(token)}});
    const read = async (url:URL) => {
      const response = await request(url);
      expect(response.status).toBe(200);
      return response.text();
    };
    const link = (html:string,label:string,base:URL) => {
      const found = [...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([^<]+)<\/a>/g)].find(a => a[2]===label);
      expect(found,`Expected link to ${label}`).toBeDefined();
      return new URL(found![1]!.replaceAll("&amp;","&"),base);
    };
    const ownerId = verifyTrackedSessionToken({workspace,token:owner}).payload!.userId;
    const subjectUserId = verifyTrackedSessionToken({workspace,token:viewer}).payload!.userId;
    const subject = {...scope,subjectUserId};
    expect((await request(entry)).status).toBe(403);
    await changeProjectTraceGrant(workspace,{action:"issue",...subject,expiresMs:Date.now()+120000},()=>ownerId);
    const first = await read(entry);
    expect(first).toContain("Support failures");
    const next = link(first,"Next page",entry);
    expect(next.searchParams.get("view")).toBe(id);
    expect(next.searchParams.get("cursor")).toBeTruthy();
    const second = await read(next);
    const select = link(second,spanIds[1]!,next);
    const sourceId = select.searchParams.get("event")!;
    const detail = await read(select);
    expect(detail).toContain(sourceId);
    expect(detail).not.toContain("PRIVATE_NAME");
    const back = link(detail,"Return to investigation results",select);
    expect(back.search).toBe(next.search);
    expect(back.hash).toBe("#span-"+sourceId);
    expect(await read(back)).toContain('id="span-'+sourceId+'"');
    const parent = link(second,spanIds[0]!,next);
    const parentBack = link(await read(parent),"Return to investigation results",parent);
    expect(parentBack.href).toBe(back.href);
    const exportUrl = link(second,"Download this page as JSON",next);
    expect(exportUrl.searchParams.get("kind")).toBe("TOOL");
    expect(exportUrl.searchParams.get("cursor")).toBe(next.searchParams.get("cursor"));
    const exported = await request(exportUrl);
    expect(exported.status).toBe(200);
    expect((await exported.json()).spans.map((s:{eventId:string}) => s.eventId)).toEqual([sourceId]);
    const direct = new URL(entry);
    direct.search = new URLSearchParams({agent:agentId,project:scope.projectId,lease:select.searchParams.get("sourceLease")!,
      trace:traceId,kind:"TOOL",status:"error",from:"1",until:"1750000000001",limit:"1"}).toString();
    const directNext = link(await read(direct),"Next page",direct);
    const directSelected = link(await read(directNext),spanIds[1]!,directNext);
    const directBack = link(await read(directSelected),"Return to investigation results",directSelected);
    expect(Object.fromEntries(directBack.searchParams)).toEqual(Object.fromEntries(directNext.searchParams));
    expect(directBack.hash).toBe(back.hash);
    const expired = new URL(next);
    expired.searchParams.set("cursor","expired");
    const expiredResponse = await request(expired);
    expect(expiredResponse.status).toBe(400);
    expect(link(await expiredResponse.text(),"Restart this investigation",expired).href).toBe(entry.href);
    const modified = new URL(entry);
    modified.searchParams.set("status","ok");
    expect((await request(modified)).status).toBe(400);
    const foreign = new URL(entry);
    foreign.searchParams.set("project","secondary");
    expect((await request(foreign,owner)).status).toBe(404);
    await changeProjectTraceGrant(workspace,{action:"revoke",...subject},()=>ownerId);
    for (const url of [entry,select,back,exportUrl]) expect((await request(url)).status).toBe(403);
  });

  it("rejects anonymous, demo, agent, admin and viewer credentials, including a link replayed after revocation", async () => {
    const path = "/api/v1/trace-projections/spans?project=primary&agent=agent-test";
    const headers: Record<string,string>[] = [{},{cookie:cookie(viewer)},{cookie:cookie(demo)},{"x-amc-admin-token":adminToken},{"x-amc-lease":agent}];
    for (const h of headers) expect((await fetch(api.url+path,{headers:h})).status).toBe(403);
    expect((await fetch(api.url+"/trace-investigation",{headers:{cookie:cookie(viewer)}})).status).toBe(403);
    revokeSessionByToken({workspace,token:owner});
    expect((await fetch(api.url+path,{headers:{cookie:cookie(owner)}})).status).toBe(403);
  });
});
