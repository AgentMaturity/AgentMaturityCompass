import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { identityConfigSchema } from "../../src/identity/identityConfig.js";
import { completeSamlAcs, startSamlLogin } from "../../src/identity/saml/samlRoutes.js";
import { appendHostAudit } from "../../src/workspaces/hostDb.js";

vi.mock("../../src/workspaces/hostDb.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/workspaces/hostDb.js")>()), appendHostAudit: vi.fn()
}));
afterEach(() => vi.useRealTimers());

const hostDir = join(tmpdir(), "amc-saml-start-limit"); // names the host, never made
const config = identityConfigSchema.parse({ identity: { version: 1, localAuth: {}, session: {}, roleMapping: { version: 1 }, providers: [{
  id: "corp", displayName: "Corp", type: "SAML", saml: {
    sp: { entityId: "http://127.0.0.1/sp", acsUrl: "http://127.0.0.1/acs" },
    idp: { entryPoint: "http://127.0.0.1/login", issuer: "http://127.0.0.1", certPemRef: "vault:idp" }, security: {} } }] } });

test("at most 1000 started SAML sign-ins wait: one more takes the place of the oldest and adds no row, so nobody is locked out", () => {
  const start = () => startSamlLogin({ hostDir, config, providerId: "corp", address: "10.0.0.1" });
  const finish = (relayState: string) => () => completeSamlAcs({ hostDir, config, providerId: "corp", samlResponseB64: "e30=", relayState });
  vi.useFakeTimers({ toFake: ["Date"] });
  const [first, second] = Array.from({ length: 1000 }, start);
  const next = start();
  expect(appendHostAudit).toHaveBeenCalledTimes(1000);
  expect(finish(first!.relayState)).toThrow("unknown or expired SAML relay state");
  for (const waiting of [second!, next]) expect(finish(waiting.relayState), "its answer is read").not.toThrow("unknown or expired SAML relay state");
  start();
  expect(appendHostAudit, "a finished sign-in leaves room").toHaveBeenCalledTimes(1001);
  vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
  expect(finish(start().relayState)).not.toThrow("unknown or expired SAML relay state");
});

test("one address that fills the list makes room itself: the people who started before it keep their sign-in", () => {
  const start = (address: string) => startSamlLogin({ hostDir, config, providerId: "corp", address }).relayState;
  const waits = (relayState: string) => {
    try { completeSamlAcs({ hostDir, config, providerId: "corp", samlResponseB64: "e30=", relayState }); return true; }
    catch (error) { return !String(error).includes("unknown or expired SAML relay state"); }
  };
  const people = ["10.0.0.7", "10.0.0.8"].map(start), flood = Array.from({ length: 2500 }, () => start("10.0.0.66"));
  expect(people.map(waits)).toEqual([true, true]);
  expect([waits(flood[0]!), waits(flood.at(-1)!)]).toEqual([false, true]);
});
