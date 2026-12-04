import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { canonicalize } from "../src/utils/json.js";
import { externalTraceContract } from "../src/eval/externalTraceResults.js";
import { readOnlineTargetScope } from "../src/eval/onlineProjectionEval.js";
import { changeProjectTraceGrant } from "../src/watch/projectTraceGrants.js";
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupGovernanceFixtures, governanceFixture, loginAs, AGENT } from "./governor/governanceFixture.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../src/leases/leaseCli.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";
import { handleOtlpHttp } from "../src/watch/otlpReceiver.js";
import { projectionLeaseRoute } from "../src/watch/traceProjection.js";
import { registerEvalOnlineCommands } from "../src/cli-eval-online-commands.js";
import { prepareOnlineJob, advanceOnlineJob, onlineJobStatus } from "../src/eval/onlineProjectionEval.js";
import { gradeObservation, evaluatorDefinition } from "../src/eval/projectionEvaluator.js";

const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});
const fixture = { status: "ok", observedMs: 100, endMs: 105, reportedTotalTokens: 0 };
async function withReceiver(workspace: string, use: (post: (ids: number[]) => Promise<void>) => Promise<void>) {
  const projectId = "support";
  ensureLeaseRevocationStore(workspace);
  const { token } = issueLeaseForCli({
    workspace,
    workspaceId: workspaceIdFromDirectory(workspace),
    agentId: AGENT,
    ttl: "5m",
    scopes: "hook:observe",
    routes: "/hooks/otlp," + projectionLeaseRoute(projectId),
    models: "*",
    rpm: 100,
    tpm: 100,
    claimKind: "synthetic_example",
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
  });
  await new Promise<void>((ok, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", ok);
  });
  try {
    await use(async (ids) => {
      const spans = ids.map((n) => ({
        traceId: "b".repeat(32),
        spanId: n.toString(16).padStart(16, "0"),
        name: "PRIVATE_SENTINEL",
        startTimeUnixNano: String(n === 9 ? 200_000_000 : 100_000_000),
        endTimeUnixNano: "105000000",
        attributes: [{ key: "gen_ai.usage.total_tokens", value: { intValue: n === 2 ? "3" : "0" } }],
        status: { code: 1 },
      }));
      const resp = await fetch("http://127.0.0.1:" + (server.address() as { port: number }).port + "/v1/traces", {
        method: "POST",
        headers: { "content-type": "application/json", "x-amc-lease": token },
        body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }),
      });
      expect(resp.status).toBe(200);
      await resp.text();
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  }
}
async function cli(args: string[]) {
  const out: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((t) => out.push(String(t)));
  try {
    const program = new Command().exitOverride();
    registerEvalOnlineCommands(program.command("eval"));
    await program.parseAsync(["node", "amc", "eval", "online", ...args]);
    return JSON.parse(out.join("\n"));
  } finally {
    log.mockRestore();
  }
}
describe("sampled online metadata evaluation", () => {
  it("uses one versioned offline grader and distinguishes unsupported, invalid and unavailable data", () => {
    expect(gradeObservation({ metric: "duration-ms", maximum: 5 }, fixture)).toMatchObject({
      score: 1,
      measured: 5,
    });
    expect(gradeObservation({ metric: "duration-ms", maximum: 1 }, { ...fixture, endMs: 99 })).toMatchObject({
      disposition: "invalid",
      score: null,
    });
    expect(gradeObservation({ metric: "reported-tokens", maximum: 0 }, fixture)).toMatchObject({
      score: 1,
      measured: 0,
    });
    expect(
      gradeObservation({ metric: "reported-tokens", maximum: 0 }, { ...fixture, reportedTotalTokens: null })
    ).toMatchObject({ disposition: "unavailable" });
    expect(gradeObservation({ metric: "span-success" }, { ...fixture, prompt: "hidden" })).toMatchObject({
      disposition: "invalid",
    });
    expect(() => evaluatorDefinition({ metric: "read-private-prompt" })).toThrow();
  });
  it("verifies the same imported contract offline and on a scoped frozen queue with distinct missing and invalid outcomes", async () => {
    const {workspace}=governanceFixture();process.chdir(workspace);
    const owner=loginAs(workspace,"external-scorer-owner",["OWNER"]);
    const keys=generateKeyPairSync("ed25519");
    const contract={schema:"amc.external-trace-evaluator/v1",evaluator:"support-check",revision:"r2",
      signingKeySha256:createHash("sha256").update(keys.publicKey.export({type:"spki",format:"der"})).digest("hex"),
      scoreField:"quality",dispositionField:"state",direction:"higher-is-better",minimum:0,maximum:5,priceScope:"externally-reported"};
    const spec={schema:"amc.online-evaluation/v1",runKey:"external",mode:"backfill",query:{agentId:AGENT,projectId:"support",fromMs:100,untilMs:200},
      evaluator:{metric:"span-success"},seed:"ordered",samplePermille:1000,cap:10,trafficClass:"synthetic_example"};
    const expectedContract=externalTraceContract(contract).digest, keyFile=join(workspace,"scorer.pem"),contractFile=join(workspace,"contract.json"),resultsFile=join(workspace,"external.json");
    writeFileSync(keyFile,keys.publicKey.export({type:"spki",format:"pem"}));writeFileSync(contractFile,JSON.stringify(contract));
    await withReceiver(workspace, async post=>{
      await post([1,2,3,4,5]);
      const job=await prepareOnlineJob(workspace,owner.tokenFile,spec);
      const {targets,scope}=readOnlineTargetScope(workspace,owner.tokenFile,job.id);
      const rows=targets.slice(0,4).map(({receivedMs,...source},i)=>({source,judgedAtMs:Date.now(),result:[
        {state:"scored",quality:0},{state:"refused"},{state:"unavailable"},{state:"scored",quality:6}
      ][i]}));
      const payload={schema:"amc.external-trace-results/v1",contractSha256:expectedContract,...scope,rows};
      const signature=sign(null,Buffer.from(canonicalize(payload)),keys.privateKey).toString("base64");
      writeFileSync(resultsFile,JSON.stringify({payload,signature}));
      const args=["external-results","--contract",contractFile,"--expect-contract",expectedContract,"--key",keyFile,"--results",resultsFile];
      const offline=await cli(args);
      const local = await cli([...args,"--job",job.id,"--session",owner.tokenFile]);
      expect(offline).toMatchObject({scorerKeySha256:contract.signingKeySha256,counts:{scored:1,invalid:1,unavailable:1,refused:1}});
      expect(local).toMatchObject({contractSha256:offline.contractSha256,populationDigest:job.populationDigest,counts:{scored:1,invalid:1,unavailable:2,refused:1}});
      expect(local.outcomes.find((r:{score:number|null})=>r.score===0)).toMatchObject({judgedAtMs:rows[0]!.judgedAtMs});
      writeFileSync(resultsFile,JSON.stringify({payload:{...payload,rows:rows.slice(1)},signature}));
      await expect(cli(args)).rejects.toThrow("signature");
    });
  });
  it("admits a fixed scoped population, excludes boundary and late spans, resumes from signed progress and reuses outcome keys", async () => {
    const { workspace } = governanceFixture();
    process.chdir(workspace);
    const owner = loginAs(workspace, "online-owner", ["OPERATOR"]),
      other = loginAs(workspace, "online-other", ["OPERATOR"]),
      reviewer = loginAs(workspace, "online-reviewer", ["APPROVER"]);
    const spec = {
      schema: "amc.online-evaluation/v1",
      runKey: "dec-window",
      mode: "window",
      query: { agentId: AGENT, projectId: "support", fromMs: 100, untilMs: 200 },
      evaluator: { metric: "reported-tokens", maximum: 1 },
      seed: "sample",
      samplePermille: 1000,
      cap: 2,
      trafficClass: "synthetic_example",
    };
    const admin=loginAs(workspace,"scope-admin",["OWNER"]);
    const subject={subjectUserId:owner.userId,agentId:AGENT,projectId:"support"};
    await changeProjectTraceGrant(workspace,{...subject,action:"issue",expiresMs:Date.now()+86400000},()=>admin.userId);
    const session = ["--session", owner.tokenFile],
      specFile = join(workspace, "online-spec.json");
    writeFileSync(specFile, JSON.stringify(spec));
    await withReceiver(workspace, async (post) => {
      await post([1, 2, 9]);
      const pre = await cli(["preview", "--spec", specFile, ...session]);
      expect(pre).toMatchObject({ eligible: 2, sampled: 2, processed: 0 });
      expect(existsSync(join(workspace, ".amc", "eval", "online"))).toBe(false);
      await expect(prepareOnlineJob(workspace, reviewer.tokenFile, spec)).rejects.toThrow("operator");
      const job = await cli(["create", "--spec", specFile, ...session]);
      expect(() => onlineJobStatus(workspace, other.tokenFile, job.id)).toThrow("unavailable");
      await expect(prepareOnlineJob(workspace,owner.tokenFile,{...spec,query:{...spec.query,projectId:"other"}},true)).rejects.toThrow(/grant/);
      expect(await prepareOnlineJob(workspace,admin.tokenFile,{...spec,query:{...spec.query,projectId:"other"}},true)).toMatchObject({eligible:0,coverage:null});
      expect(await prepareOnlineJob(workspace, owner.tokenFile, { ...spec, cap: 0 }, true)).toMatchObject({
        sampled: 0,
        omittedByCap: 2,
      });
      expect(
        await prepareOnlineJob(workspace, owner.tokenFile, { ...spec, samplePermille: 0 }, true)
      ).toMatchObject({ sampled: 0, selectedBeforeCap: 0 });
      await post([3]);
      const repeated = await cli(["create", "--spec", specFile, ...session]);
      expect(repeated.populationDigest).toBe(job.populationDigest);
      const first = await cli(["run", job.id, "--batch", "1", ...session]);
      expect(first.processed).toBe(1);
      await cli(["pause", job.id, ...session]);
      expect(await cli(["run", job.id, ...session])).toMatchObject({ state: "paused", processed: 1 });
      await cli(["resume", job.id, ...session]);
      const both = await Promise.all(
        [1, 2].map(() => advanceOnlineJob(workspace, owner.tokenFile, job.id, "run", 1))
      );
      expect(both[0]).toEqual(both[1]);
      const final = onlineJobStatus(workspace, owner.tokenFile, job.id);
      expect(final).toMatchObject({
        state: "complete",
        eligible: 2,
        sampled: 2,
        processed: 2,
        scored: 2,
        passed: 1,
        failed: 1,
        coverage: 1,
        providerCostUsd: 0,
      });
      expect(new Set(final.outcomes.map((o) => o.key)).size).toBe(2);
      expect(final.outcomes[0]).toEqual(first.outcomes[0]);
      expect(JSON.stringify(final)).not.toContain("PRIVATE_SENTINEL");
      const evaluator = join(workspace, "evaluator.json"),
        obs = join(workspace, "observation.json");
      writeFileSync(evaluator, JSON.stringify(spec.evaluator));
      writeFileSync(obs, JSON.stringify(fixture));
      const offline = await cli(["grade", "--evaluator", evaluator, "--observation", obs]);
      expect(offline).toMatchObject({ evaluatorDigest: final.evaluatorDigest, measured: 0, score: 1 });
      const backfill = await prepareOnlineJob(workspace, owner.tokenFile, { ...spec, mode: "backfill", cap: 3 });
      expect(backfill).toMatchObject({ eligible: 3, sampled: 3 });
      expect(await advanceOnlineJob(workspace, owner.tokenFile, backfill.id, "cancel")).toMatchObject({
        state: "cancelled",
      });
      expect(await advanceOnlineJob(workspace, owner.tokenFile, backfill.id, "run")).toMatchObject({
        state: "cancelled",
        processed: 0,
      });
      const path = join(workspace, ".amc", "eval", "online", job.id + ".json");
      writeFileSync(path, readFileSync(path, "utf8").replace('"within maximum"', '"forged"'));
      expect(() => onlineJobStatus(workspace, owner.tokenFile, job.id)).toThrow(/verification/);
      await changeProjectTraceGrant(workspace,{...subject,action:"revoke"},()=>admin.userId);
      expect(()=>onlineJobStatus(workspace,owner.tokenFile,backfill.id)).toThrow(/grant/);
      await expect(advanceOnlineJob(workspace,owner.tokenFile,backfill.id,"run")).rejects.toThrow(/grant/);
    });
  }, 60000);
});
