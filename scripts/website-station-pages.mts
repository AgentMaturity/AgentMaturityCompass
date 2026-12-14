// Renders the seven website/station-<id>.html pages ("Build an AI agent for <sector>") from the same data as
// website/industry-packs.json, in the site's station design (style.css + station.css). The pages are generated: change this template, then run `npm run gen-website-packs`.
// The counts it writes are the ones scripts/gen-counts.mjs would write, so the two never disagree.

export interface WebsitePack {
  id: string;
  name: string;
  summary: string;
  riskTier: string;
  questions: number;
  rules: string[];
  risks: string[];
}
export interface WebsiteStation {
  id: string;
  name: string;
  packs: WebsitePack[];
}

/** The plain words each page uses for its sector: the end of "Build an AI agent for ...", and the kinds of work. */
const SECTOR: Record<string, { h1: string; work: string }> = {
  health: { h1: "health care", work: "health records, wellness, patient care, clinical decisions, medicines and trials" },
  education: { h1: "education", work: "schools, universities, vocational training and special education" },
  environment: { h1: "the environment and critical infrastructure", work: "food, clothing, manufacturing, energy, water and sanitation" },
  mobility: { h1: "mobility and logistics", work: "communities, ports, buildings, digital infrastructure, freight and warehouses" },
  governance: { h1: "the public sector", work: "citizens' rights, elections, law-making, public services and public-private projects" },
  technology: { h1: "technology services", work: "AI services, networks, operating systems, media and partnerships" },
  wealth: { h1: "finance and work", work: "jobs, digital payments, programmes against poverty, green finance and blockchain" }
};

// The A4 risk level a project gets when it starts from a pack (src/console/assets/a4Pack.js, website/home.js).
const A4_LEVEL: Record<string, string> = { critical: "critical", "very-high": "high", high: "high", elevated: "med" };
const TIER_WORD: Record<string, string> = { critical: "Critical", "very-high": "Very high", high: "High", elevated: "Elevated" };

const esc = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const list = (items: string[]): string => `<ul>${items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`;
const questionsOf = (station: WebsiteStation): number => station.packs.reduce((sum, pack) => sum + pack.questions, 0);

/** The line icon each station shows in the station switcher. */
const ICON: Record<string, string> = {
  environment: '<circle cx="12" cy="12" r="10"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/><line x1="2" y1="12" x2="22" y2="12"/>',
  health: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  wealth: '<line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/>',
  education: '<path d="M2 3h6a4 4 0 014 4v14a3 3 0 00-3-3H2z"/><path d="M22 3h-6a4 4 0 00-4 4v14a3 3 0 013-3h7z"/>',
  mobility: '<path d="M5 12h14"/><path d="M12 5l7 7-7 7"/>',
  technology: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/>',
  governance: '<path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/><path d="M9 21v-4h6v4"/>'
};
const svg = (id: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${ICON[id] ?? ""}</svg>`;

function packItem(pack: WebsitePack, index: number): string {
  const level = A4_LEVEL[pack.riskTier] ?? "";
  const open = index === 0;
  return `            <article class="skill-item${open ? " open" : ""}" id="pack-${esc(pack.id)}">
              <h3><button class="skill-q" type="button" aria-expanded="${open}">${esc(pack.name)}<span class="skill-toggle" aria-hidden="true">${open ? "—" : "+"}</span></button></h3>
              <div class="skill-a">
                <p>${esc(pack.summary)}</p>
                <p class="pack-meta"><span>${pack.questions} questions</span><span class="risk" data-level="${level}">Risk level: ${esc(TIER_WORD[pack.riskTier] ?? pack.riskTier)}</span></p>
                <p class="pack-meta-note">A second person approves each step of a project started from this pack.</p>
                <h4>Rules to check</h4>
                ${list(pack.rules)}
                <h4>Risks to plan for</h4>
                ${list(pack.risks)}
                <p><code>amc domain pack describe --pack ${esc(pack.id)}</code></p>
                <p><a class="btn btn-outline" href="index.html?pack=${esc(pack.id)}#check-example">Try this example</a></p>
              </div>
            </article>`;
}

function switcher(station: WebsiteStation, stations: WebsiteStation[]): string {
  return stations
    .map((other) =>
      other.id === station.id
        ? `          <a href="#main-content" class="station-nav-item station-nav-active" title="${esc(other.name)}" aria-current="page" aria-label="${esc(other.name)}">${svg(other.id)}</a>`
        : `          <a href="station-${other.id}.html" class="station-nav-item" title="${esc(other.name)}" aria-label="${esc(other.name)}">${svg(other.id)}</a>`
    )
    .join("\n");
}

function otherCard(station: WebsiteStation): string {
  return `          <a href="station-${station.id}.html" class="pack-article gs">
            <div class="pack-tag">${svg(station.id)}</div>
            <div class="pack-article-body"><h3>${esc(station.name)}</h3><p class="station-card-meta">${station.packs.length} packs · ${questionsOf(station)} questions</p></div>
            <span class="pack-arrow" aria-hidden="true">↗</span>
          </a>`;
}

const NAV = `  <nav class="nav" aria-label="Main">
    <div class="nav-inner">
      <a href="./" class="nav-brand" aria-label="AMC home">amc<span class="accent">_</span></a>
      <ul class="nav-links">
        <li><a href="index.html#check-example">get started</a></li>
        <li><a href="a4.html">a4 forge</a></li>
        <li><a href="./#domains">industry packs</a></li>
        <li><a href="docs/index.html">docs</a></li>
      </ul>
      <div class="nav-right"><a href="https://github.com/AgentMaturity/AgentMaturityCompass" class="nav-cta" target="_blank" rel="noopener">github →</a><button class="nav-hamburger" aria-label="Menu" aria-controls="navMobile" aria-expanded="false"><span></span><span></span><span></span></button></div>
    </div>
  </nav>
  <div class="nav-mobile" id="navMobile">
    <a href="index.html#check-example">get started</a>
    <a href="./#install">install</a>
    <a href="a4.html">a4 forge (preview)</a>
    <a href="./#domains">industry packs</a>
    <a href="docs/index.html">docs</a>
    <a href="https://github.com/AgentMaturity/AgentMaturityCompass">github</a>
  </div>`;

const FOOTER = `  <footer class="footer">
    <div class="footer-inner">
      <div class="footer-top">
        <div><div class="footer-brand">amc<span class="accent">_</span></div><p class="footer-tagline">Build, run and check AI agents for regulated work.<br>Evidence over claims.</p></div>
        <div class="footer-col"><h2>Industry Packs</h2><a href="station-environment.html">Environment</a><a href="station-health.html">Health</a><a href="station-wealth.html">Wealth</a><a href="station-education.html">Education</a><a href="station-mobility.html">Mobility</a><a href="station-technology.html">Technology</a><a href="station-governance.html">Governance</a></div>
        <div class="footer-col"><h2>Product</h2><a href="./#install">Get AMC</a><a href="a4.html">A4 Forge</a><a href="methodology.html">How the score works</a><a href="compliance.html">Frameworks</a><a href="docs/index.html">Documentation</a><a href="playground.html">Playground</a></div>
        <div class="footer-col"><h2>Code</h2><a href="https://github.com/AgentMaturity/AgentMaturityCompass" target="_blank" rel="noopener">Source</a><a href="https://github.com/AgentMaturity/AgentMaturityCompass/releases" target="_blank" rel="noopener">GitHub Releases</a><a href="accessibility.html">Accessibility</a></div>
      </div>
      <div class="footer-bottom"><span class="footer-copy">© 2026 Agent Maturity Compass. MIT License.</span><span class="footer-copy">Evidence over claims.</span></div>
    </div>
  </footer>`;

const CTA_LINES = [
  ["4%", "5s", "0s"], ["12%", "8s", "1.8s"], ["20%", "6.5s", "0.6s"], ["28%", "7s", "2.2s"], ["36%", "5.5s", "0.3s"], ["44%", "9s", "1.5s"],
  ["52%", "6s", "0.9s"], ["60%", "7.5s", "2s"], ["68%", "5s", "0.4s"], ["76%", "8.5s", "1.2s"], ["84%", "6s", "1.8s"], ["92%", "7s", "0.7s"]
]
  .map(([left, dur, delay]) => `      <div class="gradient-cta-line" style="left:${left};--dur:${dur};--delay:${delay}"></div>`)
  .join("\n");

// The page's own behaviour: reveal on scroll (GSAP, pinned with SRI) and the pack accordion.
const PAGE_SCRIPT = `  <script src="https://cdn.jsdelivr.net/npm/gsap@3.13.0/dist/gsap.min.js" integrity="sha384-HOvlOYPIs/zjoIkWUGXkVmXsjr8GuZLV+Q+rcPwmJOVZVpvTSXQChiN4t9Euv9Vc" crossorigin="anonymous" defer></script>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.13.0/dist/ScrollTrigger.min.js" integrity="sha384-P8VzCVnT9NBUkMrpcIZrJbA7EBjJvh/fJS6PmP+4nLIM284DtsImIv8D0fFjIkeh" crossorigin="anonymous" defer></script>
  <script>
    document.addEventListener('DOMContentLoaded', function() {
      document.querySelectorAll('.gs').forEach(function(el) { el.style.opacity = '1'; el.style.transform = 'translateY(0)'; });
      if (typeof gsap !== 'undefined' && typeof ScrollTrigger !== 'undefined') {
        gsap.registerPlugin(ScrollTrigger);
        var nav = document.querySelector('.nav');
        if (nav) { ScrollTrigger.create({start:'top -60', onUpdate:function(self){ nav.classList.toggle('scrolled', self.progress > 0); }}); }
        var blocks = document.querySelector('.station-hero-blocks');
        var hero = document.querySelector('.station-hero');
        if (blocks && hero) {
          ScrollTrigger.create({ trigger: hero, start: 'top top', end: 'bottom top', scrub: 0.5, onUpdate: function(self) { blocks.style.opacity = self.progress; } });
        }
      }
      document.querySelectorAll('.skill-q').forEach(function(btn) {
        btn.addEventListener('click', function() {
          var item = btn.closest('.skill-item');
          var open = !item.classList.contains('open');
          item.classList.toggle('open', open);
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
          btn.querySelector('.skill-toggle').textContent = open ? '—' : '+';
        });
      });
    });
  </script>`;

/** One station's page. `stations` is every station, for the station switcher and the "other industries" list. */
export function renderStationPage(station: WebsiteStation, stations: WebsiteStation[]): string {
  const sector = SECTOR[station.id];
  if (!sector) throw new Error(`no page words for station ${station.id}: add it to SECTOR in scripts/website-station-pages.mts`);
  const count = `${station.packs.length} packs · ${questionsOf(station)} experimental, self-reported questions`;
  const title = `Build an AI agent for ${sector.h1}`;
  const others = stations.filter((other) => other.id !== station.id && other.packs.length > 0);
  const switchable = stations.filter((other) => ICON[other.id]);
  return `<!DOCTYPE html>
<!-- Generated by scripts/gen-website-packs.mts from the pack registry. Do not edit by hand: change
     scripts/website-station-pages.mts and run npm run gen-website-packs. -->
<html lang="en">
<head>
  <meta charset="UTF-8">
  <link rel="icon" href="favicon.ico" sizes="any">
  <link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
  <link rel="apple-touch-icon" href="apple-touch-icon.png">
  <link rel="manifest" href="manifest.json">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)} | Agent Maturity Compass</title>
  <meta name="description" content="${esc(`Start an AI agent project for ${sector.work} from an Industry Pack: the rules to check, the risks to plan for, and a first draft you correct. ${station.packs.length} packs, free. Experimental, AI-drafted, not legal advice.`)}">
  <meta name="theme-color" content="#0a0a0a">
  <link rel="canonical" href="https://agentmaturity.co/station-${station.id}.html">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:url" content="https://agentmaturity.co/station-${station.id}.html">
  <meta property="og:image" content="https://agentmaturity.co/og-card.png">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="stylesheet" href="style.css?v=14">
  <link rel="stylesheet" href="station.css?v=2">
  <link rel="stylesheet" href="anatomy.css?v=2">
</head>
<body>
  <a href="#main-content" class="skip-link">Skip to content</a>
${NAV}

  <main id="main-content" tabindex="-1">
  <section class="station-hero station-hero-plain">
    <div class="station-hero-overlay"></div>
    <div class="station-hero-blocks" aria-hidden="true"></div>
    <div class="container" style="position:relative;z-index:3">
      <nav class="station-nav gs" aria-label="Industries">
        <div class="station-nav-row">
${switcher(station, switchable)}
        </div>
      </nav>
      <p class="label">■ Industry Packs · ${esc(station.name)}</p>
      <h1 class="station-hero-title gs">${esc(station.name.split(" / ")[0])}<span class="accent">_</span></h1>
      <p class="station-hero-sub">${esc(title)}.</p>
    </div>
  </section>

  <section class="station-content">
    <div class="container">
      <div class="station-two-col gs">
        <div class="station-left">
          <h2 class="station-tagline">For work such as ${esc(sector.work)}.</h2>
          <p class="station-body">Start your agent project from the Industry Pack closest to the work. It names the rules to check and the risks to plan for, and gives you a first draft to correct. You never start from a blank page, and nothing in it is decided for you.</p>
          <dl class="station-facts">
            <div><dt>In this industry</dt><dd class="pack-count">${count}</dd></div>
            <div><dt>Price</dt><dd>Free in the current source build, with no licence or account.</dd></div>
            <div><dt>Approvals</dt><dd>Every pack is rated high risk or above, so a second person approves each step.</dd></div>
            <div><dt>The content</dt><dd>Experimental and AI-drafted. No lawyer or other expert has reviewed it. Not legal advice.</dd></div>
          </dl>
        </div>
        <div class="station-right" id="packs">
          <p class="label">■ the ${station.packs.length} packs</p>
          <div class="skills-accordion">
${station.packs.map(packItem).join("\n")}
          </div>
        </div>
      </div>
    </div>
  </section>

  <section class="station-packs" id="start">
    <div class="container">
      <p class="label">■ how to start</p>
      <h2 class="gs">Build the first one<span class="accent blink-cursor">_</span></h2>
      <div class="station-two-col gs">
        <ol class="station-steps">
          <li>Install the current source build (see <a href="./#install">install</a>). The published 1.1.1 release does not have A4 Forge, and it still locks the packs behind the earlier licence gate.</li>
          <li>Type <code>amc</code> in a terminal and choose <strong>Build an agent for my industry</strong>. AMC opens the Compass Console in your browser, at the form that starts a project. Sign in if it asks.</li>
          <li>For the industry, pick ${esc(station.name)} and the pack closest to the work.</li>
          <li>Under <strong>Who approves each step?</strong> choose <strong>A second person</strong>. As the workspace owner, use <strong>Add a person</strong>: it creates their account and shows their first password once.</li>
          <li>Name the project and press <strong>Start building</strong>. Correct the draft, answer the questions, and ask for approval when the page says so.</li>
        </ol>
        <div>
          <p class="station-body">A pack's questions are plain questions about how your agent is run. Your answers are self-reported: AMC records them as you gave them and does not check them. In a terminal, <code>amc domain pack run --pack &lt;id&gt;</code> asks a pack's questions without starting a project.</p>
          <p class="station-body">The whole build needs three people: Assemble's final approval, Adapt and Activate each need two approvers who did not write, build or ask for that step, and Adapt's final approval needs an auditor. On a laptop a project ends after Adapt. <a href="a4.html">How A4 Forge works</a></p>
        </div>
      </div>
    </div>
  </section>

  <section class="station-packs station-limits">
    <div class="container">
      <p class="label">■ limits</p>
      <h2 class="gs">What these packs will not tell you<span class="accent blink-cursor">_</span></h2>
      <div class="pack-articles">
        <div class="pack-article gs"><div class="pack-tag">01</div><div class="pack-article-body"><h3>That a rule applies to you</h3><p>The rules are AI-drafted and no lawyer has reviewed them. This is not legal advice: check each rule with your own advisers.</p></div><span></span></div>
        <div class="pack-article gs"><div class="pack-tag">02</div><div class="pack-article-body"><h3>That your agent meets a rule</h3><p>Starting from a pack, or answering its questions, does not show that the agent meets any law or standard.</p></div><span></span></div>
        <div class="pack-article gs"><div class="pack-tag">03</div><div class="pack-article-body"><h3>That your answers are true</h3><p>Pack answers are self-reported. AMC records them; it does not check them.</p></div><span></span></div>
        <div class="pack-article gs"><div class="pack-tag">04</div><div class="pack-article-body"><h3>That the content is finished</h3><p>Pack content is experimental until a named expert signs it. Rules and standards change; the pack may be out of date.</p></div><span></span></div>
      </div>
    </div>
  </section>

  <section class="station-packs" id="others">
    <div class="container">
      <p class="label">■ other industries</p>
      <h2 class="gs">Other Industry Packs<span class="accent blink-cursor">_</span></h2>
      <div class="pack-articles">
${others.map(otherCard).join("\n")}
      </div>
    </div>
  </section>

  <div class="station-breadcrumb">
    <div class="container">
      <a href="./">HOME</a> / <a href="./#domains">INDUSTRY PACKS</a> / <strong>${esc(station.name)}</strong>
    </div>
  </div>

  <section class="station-cta">
    <div class="gradient-cta-lines" aria-hidden="true">
${CTA_LINES}
    </div>
    <div class="gradient-cta-watermark" aria-hidden="true">amc</div>
    <div class="container" style="position:relative;z-index:1;text-align:center">
      <h2 class="gs">Pick a pack. <strong>Build the<br>first one<span class="accent blink-cursor">_</span></strong></h2>
      <div style="margin-top:2rem">
        <a href="./#install" class="btn btn-primary btn-xl">get amc →</a>
      </div>
    </div>
  </section>
  </main>

${FOOTER}

${PAGE_SCRIPT}
  <script src="script.js?v=14"></script>
  <script src="anatomy.js?v=2"></script>
</body>
</html>
`;
}
