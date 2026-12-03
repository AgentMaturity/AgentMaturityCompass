import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
import {initWorkspace} from "../src/workspace.js";
import {initUsersConfig, addUser, createSession, createTrackedSession, revokeSessionByToken} from "../src/auth/authApi.js";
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

  it("rejects anonymous, demo, agent, admin and viewer credentials, including a link replayed after revocation", async () => {
    const path = "/api/v1/trace-projections/spans?project=primary&agent=agent-test";
    const headers: Record<string,string>[] = [{},{cookie:cookie(viewer)},{cookie:cookie(demo)},{"x-amc-admin-token":adminToken},{"x-amc-lease":agent}];
    for (const h of headers) expect((await fetch(api.url+path,{headers:h})).status).toBe(403);
    expect((await fetch(api.url+"/trace-investigation",{headers:{cookie:cookie(viewer)}})).status).toBe(403);
    revokeSessionByToken({workspace,token:owner});
    expect((await fetch(api.url+path,{headers:{cookie:cookie(owner)}})).status).toBe(403);
  });
});
