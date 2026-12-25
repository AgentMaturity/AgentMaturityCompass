// Exercise the packaged Studio and an actual browser. The fixture models the Windows protection boundary with opaque test bytes.
// On Windows, point AMC_WINDOWS_TEST_RESOURCES at the extracted engine. A Mac build can check the same session using its own Node and SQLite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "@playwright/test";

const resources = process.env.AMC_WINDOWS_TEST_RESOURCES;
const pass = randomBytes(32).toString("hex");
const digest = data => createHash("sha256").update(data).digest("hex");
const setup = randomBytes(128), owned = randomBytes(144);
function open(profile, monitor, enroll) {
  const node = join(resources, "runtime/bin", process.platform === "win32" ? "node.exe" : "node");
  const env = Object.fromEntries(["TEMP","TMP","SystemRoot","LOCALAPPDATA","USERPROFILE","WINDIR","TMPDIR"].flatMap(k => process.env[k] ? [[k,process.env[k]]] : []));
  const script = join(resources, "windowsSession.mjs");
  const child = spawn(node, ["--no-global-search-paths", script, profile], {
    cwd: join(resources, "runtime/bin"), env: {...env, HOME: profile}, stdio: ["pipe", "pipe", "pipe"]
  });
  const closed = once(child, "close").then(([status]) => status);
  const frames = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  let logs = "";
  child.stderr.on("data", data => { logs += data; });
  const frame = async () => {
    for (;;) {
      const {done, value} = await frames.next();
      if (done) throw new Error("No launcher response. Exit code " + await closed);
      if (value.startsWith("AMC_UI ")) return JSON.parse(value.slice(7));
      logs += value;
    }
  };
  const send = message => child.stdin.write(JSON.stringify(message) + "\n");
  send({ vault:pass, pin:monitor, setup:enroll });
  return {
    child, frame, closed, send,
    async connect() {
      const identity = await frame();
      assert.equal(identity.kind, "recorder");
      assert.match(identity.fingerprint, /^[0-9a-f]{64}$/);
      if (monitor) assert.equal(identity.fingerprint, monitor);
      if (!monitor) writeFileSync(join(profile,"preview.dat"), setup, {flag:"wx"});
      send({ kind:"accept", digest:digest(enroll ? setup : owned), owned:enroll ? owned.toString("base64") : "" });
      const ready = await frame();
      assert.equal(ready.kind,"ready");
      assert.ok(ready.port > 1023 && ready.port < 65536);
      if (enroll) assert.match(ready.code, /^[a-zA-Z0-9_-]{32}$/);
      else assert.ok(!ready.code);
      return {pin:identity.fingerprint, url:"http://127.0.0.1:" + ready.port, code:ready.code};
    },
    checkLogs(...secrets) {
      for (const secret of [pass, owned.toString("base64"), ...secrets]) assert.ok(!logs.includes(secret));
    },
    async stop() {
      child.stdin.end();
      assert.equal(await closed,0);
    }
  };
}

test("a packaged Windows session binds one recorder, creates a browser owner, and refuses to re-enroll after account loss",
  {skip:!resources, timeout:240_000}, async t => {
    const profile = realpathSync(mkdtempSync(join(tmpdir(), "AMC Profile ü ")));
    const workspace = join(profile,"workspace");
    mkdirSync(workspace);
    const account = join(workspace,".amc/users.yaml");
    const permit = join(profile,"preview.dat");
    let current;
    const start = (pin, enrolling) => current = open(profile, pin, enrolling);
    t.after(() => { current?.child.kill(); });
    const initial = start("", true);
    const first = await initial.connect();
    await initial.stop(); // window closed before pairing
    const stale = start(first.pin,true);
    const tamper = await stale.connect();
    writeFileSync(permit,randomBytes(128));
    assert.equal((await fetch(tamper.url + "/auth/first-owner",{method:"POST",headers:{origin:tamper.url,"content-type":"application/json"},
      body:JSON.stringify({username:"tester",password:randomUUID(),code:tamper.code})})).status,403);
    await stale.stop();
    writeFileSync(permit,setup);
    const second = start(first.pin, true);
    const {url,code} = await second.connect();
    assert.ok(first.code !== code);
    const password = randomUUID();
    const attempt = async (challenge, base = url) => fetch(base + "/auth/first-owner", {
      method:"POST", headers:{origin:base,"content-type":"application/json"},
      body:JSON.stringify({username:"tester",password,code:challenge})
    });
    assert.equal((await attempt(first.code)).status,403);
    assert.deepEqual(readFileSync(permit),setup);
    const browser = await (process.env.AMC_PREVIEW_WEBKIT ? webkit : chromium).launch();
    try {
      const page = await browser.newPage({ viewport:{width:1320,height:850}, serviceWorkers:"block" });
      page.setDefaultTimeout(15_000);
      await page.goto(url + "/console/chat"); // where the app begins
      await page.locator('a[href*="login?next="]').click();
      await page.locator("#firstOwnerCode").fill(code);
      await page.locator("#loginUser").fill("tester");
      await page.locator("#loginPass").fill(password);
      await page.locator("#loginBtn").click();
      await page.locator("#ownerManual").click();
      assert.deepEqual(readFileSync(permit),owned);
      const {authenticatorCode} = await import(pathToFileURL(join(resources,"runtime/node_modules/agent-maturity-compass/dist/auth/totp.js")).href);
      const key = (await page.locator("#ownerManualKey").innerText()).replaceAll(" ","");
      await page.locator("#ownerCode").fill(authenticatorCode(key, Date.now()));
      await page.locator("#ownerContinue").click();
      await page.locator("#ownerBackup").waitFor();
      assert.equal(await page.locator("#ownerBackup code").count(),8);
      await page.locator("#ownerKept").check();
      await page.locator("#ownerConfirm").click();
      await page.waitForURL(url + "/console/chat");
      await page.goto(url + "/console/a4?try=1");
      await page.locator('[data-trial-station="health"]').click();
      assert.equal(await page.locator("[data-trial-station]").count(),8);
      await page.getByRole("button", { name:"Use this example", exact:true }).click();
      assert.equal((await attempt(code)).status,403);
    } finally { await browser.close(); }
    await second.stop();
    second.checkLogs(first.code,code,password);
    const wrong = start("d".repeat(64),false);
    assert.equal((await wrong.frame()).kind,"failure");
    assert.equal(await wrong.closed,1);
    const again = start(first.pin,false);
    const signed = await again.connect();
    assert.equal((await (await fetch(signed.url + "/auth/first-owner")).json()).setup,"closed");
    await again.stop();
    const stored = readFileSync(account);
    renameSync(account,account + ".preserved");
    renameSync(account + ".sig",account + ".sig.preserved");
    const lost = start(first.pin,false);
    assert.deepEqual(await lost.frame(),{kind:"recorder",fingerprint:first.pin});
    lost.send({kind:"accept",digest:digest(owned),owned:""});
    assert.deepEqual(await lost.frame(),{kind:"failure",phase:"accounts"});
    assert.equal(await lost.closed,1);
    assert.deepEqual(readFileSync(permit),owned);
    assert.deepEqual(readFileSync(account + ".preserved"),stored);
    lost.checkLogs(code,password);
  });
