import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";
import { captureLeaseTokenIssuance, issueLeaseToken } from "../src/leases/leaseSigner.js";
import { issuedDirectory } from "../src/leases/leaseIssuance.js";
import { revokeLease } from "../src/leases/leaseStore.js";

test("read signed issuance metadata without credentials, and restrict saved tool programs to a direct owner", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { otherAsOperator: true });
  try {
    const workspace = join(f.root,"workspace");
    const input = { workspace, agentId:"default", ttlMs:600000, scopes:["hook:observe" as const], routeAllowlist:["/hooks"], modelAllowlist:["*"],
      maxTokensPerMinute:10, maxRequestsPerMinute:1, maxCostUsdPerDay:null };
    for (const path of ["/leases", "/api/v1/watch/hooks", "/api/v1/mcp/servers"]) {
      const url = f.base + path;
      expect((await fetch(url)).status).toBe(401);
      for (const origin of ["https://elsewhere.invalid", f.base.replace("http:", "https:")]) {
        const response = await fetch(url, { headers: { origin, cookie: f.identities.owner!.cookie } });
        expect(response.status).toBe(403);
      }
    }
    expect((await f.request("/leases", { identity: "ada" })).status).toBe(403);
    expect((await f.request("/api/v1/watch/hooks", { identity: "ada" })).status).toBe(200);
    const first = issueLeaseToken(input);
    const other = await captureLeaseTokenIssuance(input).issue();
    const file = join(workspace,issuedDirectory,first.payload.leaseId + ".json");
    expect(readFileSync(file,"utf8").includes(first.token)).toBe(false);
    revokeLease(workspace,first.payload.leaseId,"retired");
    const result = await f.request("/leases", {identity:"other"});
    expect(result.body).toMatchObject({complete:false, leases: expect.arrayContaining([
      expect.objectContaining({leaseId:first.payload.leaseId, revoked:true}), expect.objectContaining({leaseId:other.payload.leaseId, revoked:false})])});
    expect(JSON.stringify(result.body).includes(other.token)).toBe(false);
    writeFileSync(file,"{}");
    expect(JSON.stringify((await f.request("/leases")).body)).not.toContain(first.payload.leaseId);
    const dir = join(workspace,".amc","mcp");
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,"broken.json"),"{");
    const path = "/api/v1/mcp/servers";
    expect((await f.request(path,{identity:"other"})).status).toBe(403);
    expect((await f.request(path,{headers:{"x-forwarded-host":"localhost"}})).status).toBe(403);
    const saved = await f.request(path);
    expect(saved.body.data).toMatchObject({problems:expect.arrayContaining([{scope:"project",id:"broken",reasonCode:"CONFIG_UNREADABLE"}])});
    expect(JSON.stringify(saved.body)).not.toContain(workspace);
    expect((await f.request("/integrations/status")).body).toMatchObject({placesOpen:false});
  } finally { await f.close(); }
}, 300_000);
