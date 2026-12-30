import { readFileSync } from "node:fs";
import { menuOptions } from "../../dist/setup/frontDoor.js";
import { hall, seal } from "./art.mjs";
import { page, repo } from "./frame.mjs";
const read = name => readFileSync(new URL("../../" + name, import.meta.url), "utf8");
const version = JSON.parse(read("website/publication-status.json")).channels.githubRelease.version;
if (!read("src/setup/frontDoor.ts").includes("What do you want to do?")) throw new Error("Check the first menu in frontDoor.ts");
/** The lines of `amc menu` in a new folder. */
const menu = menuOptions({ signIn: [], providerKeys: [], studioRunning: false, hasRun: false, lastChoice: null, coding: "can-set-up" });
export const labels = menu.map(({ name }) => name);
const named = choice => menu.find(({ value }) => value === choice).name;
/** The one line that a new folder does not show. */
export const oneMore = "The menu also has <strong>Open AMC in my browser</strong> while AMC is running, or when you set <strong>How much you see</strong> to <strong>Pro</strong> in the settings.";
const systems = [
  ["mac", "Mac", "Open Terminal, paste this line and press Return.", "A download for this version is not ready yet. Today one line builds it on your computer."],
  ["win", "Windows", "Open PowerShell, paste this line and press Enter.", "This preview has not been tested on a real Windows machine."],
  ["linux", "Linux", "Open a terminal, paste this line and press Enter.", "The start file exists. This path has not been checked on a Linux desktop."]
].map(([id, title, paste, note]) => {
  const win = id === "win";
  const file = "install-source." + (win ? "ps1" : "sh");
  const script = read("website/" + file);
  const command = script.match(/^#\s+((?:curl -fsSL|irm) https:.*? \| (?:sh|iex))\s*$/m)?.[1];
  const prompt = win ? "Next step: open a new terminal, go to your project folder and type: amc"
    : "Start AMC now and chat in this terminal? (Y/n)";
  const first = "AMC, built from source";
  if (!command || !script.includes(prompt) || !script.includes(first)) throw new Error("Check " + file);
  return { id, title, paste, note, file, command, prompt, first, sign: win ? "PS&gt;" : "$" };
});
const pc = ({ id, sign, command, first, prompt }) => `<div class="o-pc" data-pc="${id}"><div class="o-screen">
<p class="o-bar"><i></i><i></i><i></i><span>AMC</span></p>
<div class="o-app"><strong>Put AI agents to work.<br>Keep the evidence.</strong>${hall({did:6,next:5,sheet:"<p>What do you need?</p>"})}</div>
<pre class="o-shell"><b>${sign} ${command}</b>

${first}
…
<em>${prompt}</em></pre></div><i class="o-foot-of"></i></div>`;
const paste = ({ id, title, paste, command, file, prompt, note }) => `<div class="pane o-paste" id="${id}" role="group" aria-label="Install AMC for ${title}">
<p><strong>${title} · ${paste}</strong></p>
<code class="install-command">${command}</code><button hidden class="btn big go" data-copy>Copy the line</button>
<p class="small" role="status"></p>
<p class="o-extra">${note} <a href="${file}">Read the installer</a></p>
<p class="o-extra">${id === "win" ? prompt : "At the end it asks if AMC should start. Press Return."}</p></div>`;
export function getPage() {
  return page("get.html", "Get AMC", "Build AMC on a Mac, Windows PC or Linux computer.", `<section class="o-hero o-get-in" id="install">
<div class="o-get-top"><h1 tabindex="-1"><span id="o-get-say">Get AMC.</span> <span>Paste one line.</span></h1>
<div class="o-get-side"><p class="sub" id="o-get-state">Choose your computer. The command builds the public GitHub branch. It may be behind this page.</p>
<nav class="seg" aria-label="Your computer">${systems.map(({id,title})=>`<a href="#${id}">${title}</a>`).join("")}</nav></div></div>
<div class="o-desk" data-os="mac" data-lamp="1.8" aria-hidden="true">${systems.map(pc).join("\n")}</div>
${systems.map(paste).join("\n")}
<p class="o-terminal-help">You do not know Terminal? Send this page to the person who looks after your computers.</p>
<ul class="o-needs"><li>Free. No sign-up.</li><li>Use git and Node.js 22 or 24 with Corepack.</li><li>No administrator password.</li><li>MIT licence.</li></ul></section>
<section class="o-band on-paper o-next"><h2 class="o-h">What happens next.</h2><ol>
<li><div class="o-step" aria-hidden="true"><b>1</b><pre class="o-shell">${systems[0].first}
…
${systems[0].prompt}</pre></div>
<h3>Paste the line.</h3><p>AMC builds itself on your computer. That takes a few minutes. On Mac and Linux, press Return at the prompt to start AMC.</p></li>
<li><div class="o-step" aria-hidden="true"><b>2</b><pre class="o-shell"><b>$ amc menu</b>
What do you want to do?
${labels.map((label, i) => i === 0 ? `<em>› ${label}</em>` : label).join("\n")}</pre></div>
<h3>Open a chat.</h3><p>Type <code>amc</code> to chat in the terminal. For a browser chat, type <code>amc menu</code> in your project folder and choose <strong>${named("browser-chat")}</strong>. ${oneMore}</p></li>
<li><div class="o-step" aria-hidden="true"><b>3</b><div class="paper"><p class="small soft">Your first answer</p><p><strong>Made-up answers</strong></p>${seal({size:300,made:true,text:"DEMO CHAT · MADE-UP DATA · NO AI RAN ·",label:"Demo"})}</div></div>
<h3>Ask your first question.</h3><p>In Chat, choose an AI, type “Our meeting is on Tuesday. What detail is missing?” and press Send. Does it ask what time? To try the stand-in model instead, choose <strong>${named("demo-chat")}</strong> in the terminal menu.</p></li>
</ol></section>
<section class="o-band"><h2>Before you install</h2>
<p>Both commands download and run a script. It adds the command to your path so you can type <code>amc</code> in any folder. Running it again updates the build. Only a finished build replaces the old one.</p>
<p>Updating an older folder? When AMC asks, choose <strong>Back</strong> and run the copy command it shows. <a href="docs/read/BACKUPS.html">Check the copy</a> before going on. Your working rules stay in place until an owner signs a change.</p>
<p>If the command says the address is not found, build by hand as shown in <a href="docs/getting-started.html#install">Getting started</a>. The public installer addresses have not been checked for this build.</p>
<details><summary>Install a fixed version or remove AMC</summary>
<p>Mac and Linux</p><code>${systems[0].command} -s -- --ref &lt;commit&gt;</code>
<p>Windows</p><code>&amp; ([scriptblock]::Create((irm https://agentmaturity.co/install-source.ps1))) -Ref &lt;commit&gt;</code>
<p>To remove the source install, delete the .amc-source folder in your home folder and the line marked “AMC source install” in your shell profile. On Windows remove its bin entry from your user PATH.</p></details>
<details><summary>Older release</summary><p>The older <code>install.sh</code> installs the published ${version}. It lacks the new menu. <a href="${repo}/releases/tag/v${version}">Download ${version} from GitHub Releases</a>.</p>
<code class="install-command">curl -fsSL https://agentmaturity.co/install.sh | sh</code><br>
<code class="install-command">irm https://agentmaturity.co/install.ps1 | iex</code></details></section>
<section id="desktop" class="o-band deep"><h2>The Mac app</h2>
<p>No download of the current version is published. Build it from the source checkout with <code>npm run package:desktop</code>. It is ad-hoc signed, not notarized.</p>
<p>On first launch the macOS app opens a chat in your own workspace. Studio &gt; Keep my work makes your account. Studio &gt; Try the Demo switches to the view-only demo, and Studio &gt; Open My Workspace switches back.</p>
<a href="docs/getting-started.html">Read the guide</a></section>`, '<script defer src="look/get.js"></script>');
}
