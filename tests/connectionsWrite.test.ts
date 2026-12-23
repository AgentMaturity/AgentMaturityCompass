import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";

test("Teams previews stay private and a changed or used review confers no authority", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { otherAsOperator: true });
  const path = "/api/v1/a4/connections/channels";
  const call = (body: object, identity = "owner") => f.request(path, { body, identity });
  try {
    // Studio imports the built node module. Stub its named lookup as well as the default export.
    const dnsLookup = vi.spyOn(dns, "lookup").mockImplementation((async () => [{address:"20.1.2.3",family:4}]) as unknown as typeof dns.lookup);
    syncBuiltinESMExports();
    const marker = randomBytes(16).toString("hex");
    const add = (host: string) => ({ action: "preview", change: { op: "add", id: "work", test: false, events: [],
      address: "https://" + host + "/workflows/abc/triggers/manual/paths/invoke?sig=" + marker } });
    for (const host of ["127.0.0.1", "[::1]", "x.logic.azure.com.example.org", "x.logic.azure.com:8443"])
      expect((await call(add(host))).status).toBe(400);
    const request = add("prod-01.westus.logic.azure.com");
    expect((await call(request, "other")).status).toBe(403);
    const review = await call(request);
    expect(JSON.stringify(review.body).includes(marker)).toBe(false);
    expect(review.status).toBe(200);
    expect(dnsLookup).not.toHaveBeenCalled();
    const apply = { action: "apply", reviewId: review.body.data.reviewId as string, digest: review.body.data.digest as string };
    expect((await call({ ...apply, digest: "0".repeat(64) })).status).toBe(409);
    expect((await call(apply)).status).toBe(409);
    const next = await call(request);
    const saved = await call({ action: "apply", reviewId: next.body.data.reviewId, digest: next.body.data.digest });
    expect(saved.body.data).toMatchObject({ enabled: true, routedEvents: [], test: null });
    expect(readFileSync(join(f.root, "workspace/.amc/integrations.yaml"),"utf8").includes(marker)).toBe(false);
    expect((await f.request("/api/v1/vault/secret/integrations/work/credential")).status).toBe(403);
    expect((await call({action:"preview",change:{op:"remove",id:"work"}})).body.code).toBe("LAST_CHANNEL");
  } finally { vi.restoreAllMocks(); syncBuiltinESMExports(); await f.close(); }
}, 300_000);
