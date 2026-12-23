import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { openPrivately, verifiedStudio } from "../../src/setup/openPrivately.js";
import { ensureAdminToken, writeStudioState } from "../../src/studio/studioState.js";

test("the Mac opener receives a link only on stdin, and never over SSH", async () => {
  const dir = mkdtempSync(join(tmpdir(), "open-"));
  const url = "http://127.0.0.1:1/console/chat#start=" + randomBytes(24).toString("base64url");
  writeFileSync(join(dir,"osascript"),'#!/bin/sh\nprintf "%s" "$*" > "$PATH/args"\n/bin/cat > "$PATH/input"\n',{mode:0o700});
  expect(await openPrivately(url, {PATH:dir,SSH_TTY:"tty"}, "darwin")).toBe(false);
  expect(await openPrivately(url, {PATH:dir}, "darwin")).toBe(true);
  expect(readFileSync(join(dir,"args"),"utf8").includes(url)).toBe(false);
  expect(readFileSync(join(dir,"input"),"utf8").includes(url)).toBe(true);
  expect(await openPrivately(url, {PATH:dir}, "linux")).toBe(false);
});

test("another listener gets neither the link nor the admin credential", async () => {
  const workspace = mkdtempSync(join(tmpdir(),"port-"));
  const token = ensureAdminToken(workspace);
  let received = "";
  const server = createServer((req,res) => { received += JSON.stringify([req.url, req.headers]); res.end('{"ok":true}'); });
  await new Promise<void>(done => server.listen(0,"127.0.0.1",done));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    writeStudioState(workspace, { pid:process.pid, apiPort:address.port, host:"127.0.0.1", gatewayPort:0, proxyPort:0,
      dashboardPort:0, startedTs:Date.now(), vaultUnlocked:true, untrustedConfig:false, currentAgent:"default", logFile:"" });
    expect(await verifiedStudio(workspace)).toBeNull();
    expect(received.includes("healthz")).toBe(true);
    expect(received.includes(token) || received.includes("#start")).toBe(false);
  } finally { server.close(); }
});
