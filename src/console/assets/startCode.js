// First dependency of api.js. Keep this independent of the shell and its requests.
let owner = "";

/** @returns {string} The setup form takes the code once. */
export function takeOwnerCode() {
  const value = owner;
  owner = "";
  return value;
}

async function exchange(code) {
  try {
    const response = await fetch("/auth/start", {
      method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error",
      cache: "no-store", referrerPolicy: "no-referrer", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code })
    });
    if (response.status === 429) return "limited";
    if (response.status === 403) return "linkDone";
    if (response.status !== 200) return "requestFailed";
    return (await response.json().catch(() => null))?.ok === true ? "" : "requestFailed";
  } catch {
    try {
      if ((await fetch("/healthz", { cache: "no-store", redirect: "error" })).ok) return "requestFailed";
    } catch { /* Studio is not answering either request. */ }
    return "offline";
  }
}

function begin(browser) {
  const here = browser?.location;
  const fragment = here?.hash;
  if (!fragment || !fragment.includes("=")) return null;
  const fields = new URLSearchParams(fragment.slice(1));
  if (!fields.has("start") && !fields.has("owner")) return null;
  const { history } = browser;
  history.replaceState(history.state, "", here.pathname + here.search);
  const match = /^#(start|owner)=([\w-]{32})$/.exec(fragment);
  if (!match || here.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(here.hostname)
      || !here.pathname.startsWith("/console/")) return Promise.resolve("linkDone");
  if (match[1] === "start") return exchange(match[2]);
  if (!/^\/console\/login(?:\.html)?$/.test(here.pathname)) return Promise.resolve("linkDone");
  owner = match[2];
  return null;
}

/** @type {Promise<string> | null} Empty on success. No extra wait on ordinary pages. */
export const startReady = begin(globalThis.window);
