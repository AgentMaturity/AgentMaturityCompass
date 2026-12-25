import { randomUUID } from "node:crypto";
import { mkdtempSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { installLayer, removeLayer } from "../helpers/managedLayer.js";
import { initWorkspace } from "../../src/workspace.js";
import { enableLanMode } from "../../src/pairing/lanMode.js";
import { mayStartHere } from "../../src/studio/startLink.js";
import { peopleState } from "../../src/auth/firstPerson.js";
import { prepareFirstChat } from "../../src/cli-account-commands.js";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

test("agent, CI, proxy, hosted, managed consent, LAN and broken settings create no first person", async () => {
  const workspace = mkdtempSync(join(tmpdir(),"no-link-"));
  const ttys = [process.stdin, process.stdout].map(stream => ({stream, tty:Object.getOwnPropertyDescriptor(stream,"isTTY")}));
  try {
    clearAgentMarkersForTest();
    for (const {stream} of ttys) Object.defineProperty(stream,"isTTY",{value:true,configurable:true});
    vi.stubEnv("AMC_VAULT_PASSPHRASE",randomUUID());
    for (const key of ["CI","GITHUB_ACTIONS","AMC_BIND","AMC_TRUSTED_PROXY_HOPS","AMC_HOST_DIR"]) vi.stubEnv(key,undefined);
    initWorkspace({workspacePath:workspace,trustBoundaryMode:"isolated"});
    const here = () => mayStartHere({workspace,host:"127.0.0.1"});
    expect(here()).toBe(true);
    const refused = async () => {
      await prepareFirstChat(workspace);
      expect(peopleState(workspace)).toBe("nobody");
    };
    for (const [name,value] of Object.entries({CI:"true", CODEX_CI:"1", AMC_HOST_DIR:workspace, AMC_TRUSTED_PROXY_HOPS:"1", AMC_BIND:"0.0.0.0"})) {
      vi.stubEnv(name,value);
      await refused();
      vi.stubEnv(name,undefined);
    }
    installLayer({folderTrust:{requirePersonConsent:true}});
    expect(here()).toBe(false);
    await refused();
    removeLayer();
    expect(here()).toBe(true);
    appendFileSync(join(workspace,".amc","amc.config.yaml"),"\n# unsigned change\n");
    expect(here()).toBe(false);
    await refused();
    const lan = mkdtempSync(join(tmpdir(),"lan-"));
    initWorkspace({workspacePath:lan,trustBoundaryMode:"isolated"});
    enableLanMode({workspace:lan,bind:"127.0.0.1",port:43217});
    expect(mayStartHere({workspace:lan,host:"127.0.0.1"})).toBe(false);
    await prepareFirstChat(lan);
    expect(peopleState(lan)).toBe("nobody");
  } finally {
    for (const {tty,stream} of ttys) {
      if (tty) Object.defineProperty(stream,"isTTY",tty);
      else delete (stream as {isTTY?:boolean}).isTTY;
    }
    vi.unstubAllEnvs();
    removeLayer();
  }
}, 180000);
