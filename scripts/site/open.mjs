import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { page, repo } from "./frame.mjs";
import { ico } from "./icons.mjs";
const envelope = `<svg viewBox="0 0 640 430"><defs><linearGradient id="o-e1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#dfe7e2"/></linearGradient><filter id="o-e2" x="-10%" y="-10%" width="120%" height="140%"><feGaussianBlur stdDeviation="9"/></filter></defs><rect width="640" height="430" rx="10" fill="#cfdad4"/><path d="M0 10 310 238 0 424Z" fill="#e6ece8"/><path d="M640 10 330 238 640 424Z" fill="#dce5e0"/><path d="M4 428 292 222Q320 204 348 222L636 428Q636 430 630 430H10Q4 430 4 428Z" fill="#f7faf8"/><path d="M0 10 298 262Q320 280 342 262L640 10Z" fill="#0a2a18" opacity=".34" filter="url(#o-e2)"/><path d="M0 9Q1 0 10 0H630Q639 0 640 9L346 238Q320 258 294 238Z" fill="url(#o-e1)"/></svg>`;
const safe = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const ink = (code) => safe(code).replace(/(`[^`]*`|"[^"]*")|\b(const|let|for|of|if|this|try|catch|as)\b/g, (m, text) => (text ? `<i>${m}</i>` : `<b>${m}</b>`));

function excerpt(file, token, count) {
  const source = readFileSync(file, "utf8").split("\n");
  const start = source.findIndex(line => line.includes(token));
  if (start < 0) throw new Error("Locate " + token + " in " + file);
  return `<p>${file}</p>` + source.slice(start, start + count).map((code, i) =>
    `<code data-line="${start + i + 1}"><small>${start + i + 1}</small>${ink(code.trimEnd())}</code>`).join("\n");
}
const spots = [
  ["join", "eventHash =", "It joins each record to the one before.", "A record’s fingerprint includes the previous fingerprint."],
  ["sign", "writerSig =", "It signs the record.", "AMC signs that fingerprint with a key of its own."],
  ["find", "(recalculated !==", "It finds a change.", "A changed record no longer matches its fingerprint. The check fails and names the record."]
];
const copy = '<button class="btn" hidden data-copy>Copy</button><small role="status"></small>';
const marker = (name, n) => `<!-- amc:count:${name} -->${n.toLocaleString("en-US")}<!-- /amc:count -->`;
export async function openPage() {
  const counts = JSON.parse(execFileSync(process.execPath, ["scripts/gen-counts.mjs"], { encoding:"utf8" }));
  const { levelReach } = await import("../../dist/diagnostic/levelSemantics.js");
  const { questionBank } = await import("../../dist/diagnostic/questionBank.js");
  const { total, canReach } = levelReach(questionBank);
  if (total !== counts.diagnosticQuestions) throw new Error("Rebuild AMC before generating Open source.");
  const some = canReach.L2, none = total - some;
  const source = excerpt("src/ledger/ledger.ts","const canonicalMetadata = canonicalMetadataForHash",12)
    + excerpt("src/ledger/ledgerVerification.ts",'let previousHash = "GENESIS"',12);
  const places = spots.map(([id, token, t, x],i) => {
    const line = source.split("\n").find(s => s.includes(token))?.match(/data-line="(\d+)"/)?.[1];
    if (!line) throw new Error("Check source for " + token);
    return `<button disabled data-val="${id}" data-line="${line}" aria-pressed="${i === 0}"><strong>${t}</strong><span>${x}</span></button>`;
  }).join("\n");
  const commands = [["Get it", readFileSync("website/install-source.sh","utf8").split("\n").find(s=>s.startsWith("#   curl")).slice(4)],
    ["Start it","amc"], ["Check records","amc verify"]];
  const build = [`git clone ${repo}.git`,"cd AgentMaturityCompass","pnpm install --frozen-lockfile","pnpm run build","npm test"];
  return page("open.html", "Open source", "Read AMC’s source, check the limits of its scores and report a security problem.", `
<section class="o-hero o-code-in"><h1 tabindex="-1"><span>Read</span> <span>every line.</span></h1>
<div class="o-code-say"><p class="sub">The MIT licence lets you use, change and share AMC for free. These are its real lines.</p>
<a class="btn big go" href="${repo}">Open the code on GitHub</a></div>
<div class="o-lens" data-lamp="1.1" aria-hidden="true"><div class="o-source paper" data-on="join">${source}</div></div>
<div class="o-places" role="group" aria-label="Show a place in the code">${places}</div>
<ul class="pane o-three">${commands.map(([label,c])=>`<li><span>${label}</span><code>${c}</code>${copy}</li>`).join("")}</ul></section>
<section class="o-band on-paper o-inside"><h2 class="o-h">Inside AMC.</h2><div class="o-comb">
${[["code","cliCommandPaths","CLI command paths"],["tests","testFiles","test source files"]].map(([part,key,label])=>
    `<p data-part="${part}" style="--n:${Math.round(100*counts[key]/Math.max(counts.cliCommandPaths,counts.testFiles))}"><i aria-hidden="true"></i><strong>${marker(key,counts[key])}</strong><span>${label}</span></p>`).join("")}</div>
<p class="sub">These are inventory counts. See <a href="${repo}/actions">test results</a> for each build.</p></section>
<section class="o-band o-black o-measured" data-theme="dark"><div class="o-two"><h2 class="o-h">What is measured, and what is not.</h2>
<p class="sub">AMC asks ${marker("diagnosticQuestions",total)} questions in the default score. A self-reported answer can reach level 1 at most. Recorded work can raise some answers higher. <a href="methodology.html">Read the scoring rules</a>.</p></div>
<div class="o-dots" aria-hidden="true">${"<b></b>".repeat(some)}${"<i></i>".repeat(none)}</div>
<p class="o-key"><span><b></b>${some} can rise above level 1</span><span><i></i>${none} cannot rise yet</span></p>
<p class="o-plain">Guardrail text detectors use pattern checks. Accuracy not measured.</p>
<p class="o-plain">The examples were drafted by AI. No expert has checked them, and they are not legal advice.</p></section>
<section class="o-band on-paper o-help"><div><h2 class="o-h">Help build it.</h2><ul>
<li><h3>Fix a small bug.</h3><a href="${repo}/issues?q=is%3Aopen%20label%3A%22good%20first%20issue%22">See the small bugs</a></li>
<li><h3>Make a document clearer.</h3><a href="${repo}/blob/main/CONTRIBUTING.md">Read how to contribute</a>.</li>
<li><h3>Ask a question.</h3><a href="${repo}/discussions">GitHub Discussions</a></li></ul></div>
<div class="o-build"><pre class="o-shell"><code>${build.join("\n")}</code></pre>${copy}</div></section>
<section class="o-band deep o-private"><div><h2 class="o-h" id="o-safety" tabindex="-1">A security problem? Report it in private.</h2>
<p class="sub">Use “Report a vulnerability” on GitHub. Keep details out of public issues. <a href="${repo}/blob/main/SECURITY.md">Read the security policy</a>.</p>
<a class="btn big" href="${repo}/security/advisories/new">Open the private form</a></div>
<div class="o-letter" aria-hidden="true">${envelope}<b>${ico("lock",24)}</b></div></section>`,
    '<script defer src="look/open.js"></script>');
}
