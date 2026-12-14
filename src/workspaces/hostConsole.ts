import type { ServerResponse } from "node:http";
import { CONSOLE_CONTENT_SECURITY_POLICY, serveConsolePath } from "../console/consoleServer.js";

/**
 * The host console (LIVE-RUNTIME-15): the portfolio page, its script and the host event hub, kept out of the router.
 * Workspace names are host-admin input, so the script builds rows with textContent and encodes the link; the page
 * carries the console's CSP (no inline script), so a crafted name cannot script another host admin's browser.
 */
interface HostEventPayload {
  type: string;
  ts: number;
  workspaceId?: string;
  summaryHash?: string;
  version?: number;
}

export class HostSseHub {
  private readonly clients = new Set<ServerResponse>();

  add(res: ServerResponse): void {
    this.clients.add(res);
  }

  remove(res: ServerResponse): void {
    this.clients.delete(res);
  }

  emit(event: HostEventPayload): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  closeAll(): void {
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // noop
      }
    }
    this.clients.clear();
  }
}

const HOST_PAGE = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AMC · Workspaces</title><link rel="stylesheet" href="./assets/styles.css">
<style>
  .company { margin: 0 auto; padding: 24px 16px 60px; max-width: 950px; }
  .company [hidden] { display: none; }
  .company #status { text-align: center; margin: 12px auto; }
  .company #status:empty { display: none; }
  #companyTitle { display: flex; align-items: center; gap: 10px; padding-bottom: 18px; font-weight: 700; border-bottom: 1px solid var(--line); }
  #companyTitle button { margin-left: auto; }
  #account label { display: grid; gap: 6px; margin: 20px 0; }
  #account input, #account button { width: 100%; min-height: 46px; }
  #portfolio { margin-top: 22px; }
  .company td { overflow-wrap: anywhere; }
  @media (max-width: 660px) {
    .company table, .company tbody, .company tr, .company td { display: block; width: 100%; min-width: 0; }
    .company tr { background: var(--surface); border: 1px solid var(--line); padding: 14px; border-radius: 12px; margin: 16px 0; }
    .company td { border: 0; padding: 4px; }
    .company td:nth-child(2) { font-weight: 700; font-size: 20px; }
    .company td:nth-child(4)::before { content: "Your roles · "; }
    .company thead { display: none; }
    .company td a { display: block; font-weight: 600; text-align: center; color: white; border-radius: 10px; padding: 12px; margin-top: 8px; background: #157841; }
  }
</style></head><body>
<main class="company">
<div id="companyTitle"><img src="./assets/icons/compass.svg" alt="" width="34" height="34">AMC · Team access<button id="signOut" class="secondary" hidden>Sign out</button></div>
<p id="status" role="status">Checking your sign-in…</p>
<div id="auth">
  <section class="card auth-card" id="account" hidden><h1>Sign in</h1>
  <p class="auth-lead">Use the account your team gave you to open a workspace.</p>
  <form method="post" id="companyLogin">
  <label>Username<input id="u" autocomplete="username" required></label>
  <label>Password<input type="password" id="p" autocomplete="current-password" required></label>
  <button id="login" type="submit">Continue</button>
  </form></section>
</div>
<section id="portfolio" hidden><h1>Your workspaces</h1><p id="empty">Ask your administrator for access to a workspace.</p>
<table id="tbl"><thead><tr><th>Workspace ID</th><th>Name</th><th>Status</th><th>Your roles</th><th>Open</th></tr></thead><tbody></tbody></table>
</section>
</main>
<script type='module' src='/host/console/assets/host.js'></script></body></html>`;

const HOST_SCRIPT = `import { showOwnerCheck } from "./ownerCheck.js";
const byId = id => document.getElementById(id);
const st = byId("status"), auth = byId("auth"), tbody = document.querySelector('#tbl tbody');
async function api(path, body) {
  const r = await fetch('/host/api/' + path, { credentials: 'same-origin', cache: 'no-store',
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  if (!r.ok) throw Object.assign(new Error('Request refused'), { status: r.status });
  return r.json();
}
const io = {
  checkOwner: body => api('owner-check', body),
  logout: () => api('logout', {}),
  whoami: () => api('auth/me')
};
const message = error => {
  st.textContent = error.status === 429 ? 'Too many tries. Wait a minute before trying again.' :
    error.status === 401 ? 'Check your username and password.' : 'Sign-in is unavailable. Contact your team administrator.';
};
const cell = (row, text, code) => {
  const td = document.createElement('td');
  const target = code ? td.appendChild(document.createElement('code')) : td;
  target.textContent = text;
  row.appendChild(td);
};
async function load() {
  try {
    const j = await api('workspaces');
    tbody.replaceChildren();
    st.textContent = '';
    auth.replaceChildren();
    byId('portfolio').hidden = false;
    byId('signOut').hidden = false;
    byId('empty').hidden = j.workspaces.length > 0;
    byId('tbl').hidden = j.workspaces.length === 0;
    for (const w of j.workspaces || []) {
      const tr = document.createElement('tr');
      cell(tr, String(w.workspaceId), true);
      cell(tr, String(w.name));
      cell(tr, String(w.status));
      cell(tr, (w.roles || []).join(', '));
      const link = document.createElement('a');
      link.href = '/host/api/workspaces/' + encodeURIComponent(String(w.workspaceId)) + '/open';
      link.textContent = 'Open';
      tr.appendChild(document.createElement('td')).appendChild(link);
      tbody.appendChild(tr);
    }
  } catch (error) {
    if (error.status !== 401) return message(error);
    await promptOwner();
  }
}
async function promptOwner() {
  const pending = await io.checkOwner();
  st.textContent = '';
  if (pending.step) return showOwnerCheck(auth, pending, load, io);
  byId('account').hidden = false;
}
byId('signOut').addEventListener('click', async () => {
  try { await io.logout(); location.reload(); } catch { st.textContent = 'Sign-out failed. Try again.'; }
});
byId('companyLogin').addEventListener('submit', async event => {
  event.preventDefault();
  const button = byId('login');
  if (button.disabled) return;
  button.disabled = true;
  try {
    const username = byId('u').value.trim(), password = byId('p').value;
    byId('p').value = '';
    const response = await api('login', { username, password });
    if (response.check) await promptOwner();
    else await load();
  } catch (error) { message(error); }
  finally { button.disabled = false; }
});
load().catch(message);
`;

/** Serves /host/console (redirect), the page and its script; false for any other path. */
export function serveHostConsole(pathname: string, res: ServerResponse): boolean {
  if (pathname === "/host/console") {
    res.writeHead(302, { location: "/host/console/host.html" }).end();
    return true;
  }
  if (pathname === "/host/console/host.html") {
    res.setHeader("content-security-policy", CONSOLE_CONTENT_SECURITY_POLICY);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(HOST_PAGE);
    return true;
  }
  if (["ownerCheck.js", "styles.css", "tokens.css", "motion.css", "icons/compass.svg"].some(file => pathname === "/host/console/assets/" + file))
    return serveConsolePath(pathname.slice(5), res);
  if (pathname === "/host/console/assets/host.js") {
    res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" }).end(HOST_SCRIPT);
    return true;
  }
  return false;
}
