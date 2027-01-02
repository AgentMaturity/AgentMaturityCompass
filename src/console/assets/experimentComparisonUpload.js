import { withBase } from "./api.js";

const form = document.getElementById("experiment-comparison");
const status = document.getElementById("comparison-status");
const output = document.getElementById("comparison-output");
const frame = document.getElementById("comparison-frame");
const sessions = document.getElementById("comparison-sessions");
const limit = 8 * 1024 * 1024;
let current;

function reset() {
  current?.abort();
  output.querySelector("#comparison-report")?.remove();
  sessions.querySelector("ul").replaceChildren();
  sessions.hidden = true;
  output.hidden = true;
  status.textContent = "";
}
form.addEventListener("change", reset);

async function readFile(file) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    await file.arrayBuffer()
  );
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  reset();
  current = new AbortController();
  const signal = current.signal;
  try {
    const [manifest] = form.elements.manifest.files;
    const packets = [...form.elements.packets.files];
    if (
      !manifest ||
      packets.length < 2 ||
      packets.length > 64 ||
      manifest.size > 256 * 1024
    )
      throw Error(
        "Select a manifest up to 256 KiB and 2 to 64 signed packet files."
      );
    if (
      manifest.size + packets.reduce((sum, file) => sum + file.size, 0) >
      limit
    )
      throw Error("The comparison upload exceeds 8 MiB.");
    status.textContent = "Verifying the signed packets…";
    const request = {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
    };
    const proof = await fetch(
      withBase("/api/v1/native-tasks/options"),
      request
    );
    const csrf = proof.ok ? (await proof.json())?.data?.nativeCsrfToken : null;
    if (typeof csrf !== "string" || !/^[a-f0-9]{64}$/.test(csrf))
      throw Error("Sign in as a workspace owner.");
    const body = JSON.stringify({
      manifest: await readFile(manifest),
      packets: await Promise.all(
        packets.map(async (file) => ({
          name: file.name,
          content: await readFile(file),
        }))
      ),
    });
    if (new Blob([body]).size > limit)
      throw Error("The encoded comparison upload exceeds 8 MiB.");
    const response = await fetch(
      withBase("/api/v1/decision-reads/comparison"),
      {
        ...request,
        method: "POST",
        body,
        headers: {
          "content-type": "application/json",
          "x-amc-native-intent": "task-workspace-v1",
          "x-amc-native-csrf": csrf,
        },
      }
    );
    if (!response.ok) {
      if (response.status === 403)
        throw Error("Sign in as a current workspace owner.");
      throw Error(
        "Comparison refused. Check filenames, the manifest, signatures and shared experiment scope."
      );
    }
    const result = await response.json();
    if (signal.aborted) return;
    const report = frame.content.firstElementChild.cloneNode(true);
    report.srcdoc = result.html;
    frame.after(report);
    for (const id of result.sessionIds) {
      const item = document.createElement("li");
      if (/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,255}$/.test(id)) {
        const link = document.createElement("a");
        link.href = withBase(
          "/api/v1/evidence/sessions/" +
            encodeURIComponent(id) +
            "/export?format=json"
        );
        link.textContent = id;
        item.append(link);
      } else {
        item.textContent = id;
      }
      sessions.querySelector("ul").append(item);
    }
    sessions.hidden = !result.sessionIds.length;
    output.hidden = false;
    status.textContent =
      "Verified " +
      result.verifiedPackets +
      " packets across " +
      result.arms +
      " candidates.";
  } catch (error) {
    if (!signal.aborted)
      status.textContent =
        error instanceof Error ? error.message : "Comparison unavailable.";
  }
});
