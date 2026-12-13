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
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > limit) throw Error(tooBig);
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

form.addEventListener("input", () => { status.textContent = ""; });
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (check.disabled || !file.files.length) return;
  file.disabled = key.disabled = check.disabled = true;
  status.textContent = "Checking on this device…";
  try {
    if (!globalThis.crypto?.subtle || !globalThis.DecompressionStream) throw Error("This browser lacks the required offline checks. Use the CLI.");
    const result = await checkBundleTar(await unpack(file.files[0]), key.value);
    status.textContent = "Signature and file hashes match the supplied key. Checked " + result.files +
      " files. Ledger signatures and issuer identity remain unchecked." +
      (result.ignoredAttributes ? " Ignored " + result.ignoredAttributes + " macOS attribute files." : "");
  } catch (error) {
    status.textContent = "Check failed. " + (error.name === "NotSupportedError" ? "This browser cannot verify Ed25519. Use the CLI." :
      error.name === "DataError" ? "Signature check failed. Check your public key." : error.message.slice(0, 160));
  } finally {
    file.disabled = key.disabled = check.disabled = false;
  }
});
