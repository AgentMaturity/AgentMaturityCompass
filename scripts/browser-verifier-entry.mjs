import { checkBundleTar } from "../packages/verifier/src/browser.ts";

const form = document.querySelector("#bundle-form");
const status = document.querySelector("#bundle-result");
const file = document.querySelector("#bundle-file");
const key = document.querySelector("#bundle-key");
const check = document.querySelector("#check-bundle");
const limit = 32 * 1024 * 1024;
const tooBig = "Bundle exceeds the browser limit. Use the offline CLI.";
async function unpack(input) {
  if (input.size > limit) throw Error(tooBig);
  const stream = input.stream().pipeThrough(new DecompressionStream("gzip"));
  const chunks = [];
  let length = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    length += chunk.length;
    if (length > limit) { await reader.cancel(); throw Error(tooBig); }
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}


const keyFile = document.querySelector("#bundle-key-file");
const intro = document.querySelector("#bundle-intro");
const analysis = document.querySelector("#bundle-analysis");
const heading = document.querySelector("#receipt-title");
const writable = [file, key, keyFile, check];
const displayScore = value => String(Number(value.toFixed(4)));
const instant = time => new Date(time).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
let revision = 0;

function message(state, title, text) {
  heading.textContent = title;
  status.dataset.state = state;
  status.textContent = text;
  intro.hidden = state !== "new";
  analysis.replaceChildren();
  analysis.hidden = true;
}

function node(parent, tag, value, name) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (name) element.className = name;
  parent.append(element);
  return element;
}

function showResult(result) {
  const { level } = result;
  const signature = `Signature and file hashes match the supplied key. Checked ${result.files} ${result.files === 1 ? "file" : "files"}.` +
    (result.ignoredAttributes ? ` Ignored ${result.ignoredAttributes} macOS attribute files.` : "");
  const outcome = level.status === "matched" ? "The score adds up" :
    level.status === "failed" ? "Score check failed" : "Score unavailable";
  const detail = level.status === "matched" ? "" : level.reason + " ";
  message(level.status, "Check result", `${outcome}. ${detail}${signature}`);
  analysis.hidden = false;
  if (level.status !== "matched") {
    node(analysis, "p", level.status === "failed"
      ? "Ask the sender to check the original report and its signing key before relying on this record."
      : "To check the math, ask for a new export from a supported assessment. Older exports can still pass the file check.");
    return;
  }
  node(analysis, "strong", displayScore(level.recomputed) + " out of 5", "receipt-value");
  node(analysis, "p", `Reported ${displayScore(level.reported)} · Recalculated ${displayScore(level.recomputed)}`, "receipt-count");
  const evidence = level.issuerEvidence;
  node(analysis, "h3", "What the sender recorded");
  node(analysis, "p", `${evidence.observed} observed · ${evidence.attested} attested · ${evidence.selfReported} self-reported`);
  node(analysis, "p", `${level.covered} of ${level.counted} counted questions refer to evidence (${Number((100 * evidence.coverage).toFixed(2))}%).`);
  node(analysis, "p", `The sender’s trust rating is “${evidence.trust}”.`, evidence.trust === "HIGH TRUST" ? undefined : "receipt-caution");
  node(analysis, "p", level.boundary, "receipt-sources");
  node(analysis, "h3", "The five layer averages");
  for (const layer of level.layers) {
    const row = node(analysis, "div", "", "receipt-layer");
    node(row, "span", layer.layerName);
    node(row, "strong", displayScore(layer.avgFinalLevel));
    const bar = node(row, "progress", "");
    bar.max = 5;
    bar.value = layer.avgFinalLevel;
    bar.setAttribute("aria-label", layer.layerName + " out of 5");
    bar.setAttribute("aria-valuetext", displayScore(layer.avgFinalLevel) + " out of 5");
  }
  const info = node(analysis, "details", "");
  node(info, "summary", "See the calculation and time window");
  node(info, "p", `Counted ${level.counted} of ${level.questions} questions. Each question uses the lower of the claimed and supported levels. Each layer contributes equally to the final score.`);
  if (level.maximum !== null) node(info, "p", `The sender supplied a previous score of ${displayScore(level.maximum)} as a ceiling on each layer. This check does not verify the earlier report.`);
  node(info, "p", "The question set limits which levels a question can reach. These counts show what is possible, including excluded questions.");
  node(info, "p", level.reach.map((count, index) => `L${index} · ${count}`).join("  /  "));
  node(info, "p", `From ${instant(level.windowStartTs)} to ${instant(level.windowEndTs)}.`);
  node(info, "p", `Agent ${level.agentId} · Run ${level.runId}`);
  node(info, "p", `Method ${level.method} · ${level.questionSet}`);
  node(info, "p", `Method fingerprint (SHA-256) ${level.methodHash}`);
}

form.addEventListener("input", event => {
  ++revision;
  message("new", "What you can check", "");
  if (event.target === key) {
    keyFile.value = "";
    if (/PRIVATE KEY/.test(key.value)) {
      key.value = "";
      message("failed", "Use a public key", "Private key cleared. Ask for the auditor’s public key.");
    }
  }
});

keyFile.addEventListener("change", async () => {
  const current = ++revision;
  key.value = "";
  const pem = keyFile.files[0];
  if (!pem) return;
  for (const control of writable) control.disabled = true;
  try {
    if (pem.size > 4096) throw Error();
    const text = (await pem.text()).trim();
    if (current !== revision) return;
    if (!/^-----BEGIN PUBLIC KEY-----\s+[A-Za-z0-9+/=\s]+\s+-----END PUBLIC KEY-----$/.test(text)) throw Error();
    key.value = text;
    message("new", "What you can check", "Public key loaded. Check that you trust the source.");
  } catch (error) {
    if (current !== revision) return;
    keyFile.value = "";
    message("failed", "Use a public key", error.name === "NotReadableError" ? "This browser could not read the file. Try pasting the public key." :
      "Choose an Ed25519 public key in PEM format, up to 4 KiB. Keep the private key with the sender.");
  } finally { for (const control of writable) control.disabled = false; }
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (check.disabled || !file.files.length) return;
  const current = ++revision;
  for (const control of writable) control.disabled = true;
  message("pending", "Checking the record", "Checking on this device…");
  try {
    if (!globalThis.crypto?.subtle || !globalThis.DecompressionStream) throw Error("This browser lacks the required offline checks. Use the CLI.");
    const result = await checkBundleTar(await unpack(file.files[0]), key.value);
    if (revision === current) showResult(result);
  } catch (error) {
    if (revision === current) message("failed", "Check result", "Check failed. " +
      (error.name === "NotSupportedError" ? "This browser cannot verify Ed25519. Use the CLI." :
       error.name === "DataError" ? "Signature check failed. Check your public key." :
       error.name === "NotReadableError" ? "This browser could not read the bundle. Open a local copy in another browser." :
       error instanceof TypeError ? "Choose the original .amcbundle file and its public key." : String(error.message).slice(0, 160)));
  } finally {
    for (const control of writable) control.disabled = false;
    if (revision === current) heading.scrollIntoView({ block: "nearest" });
  }
});
