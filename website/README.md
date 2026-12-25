# AMC website

The public site for [Agent Maturity Compass](https://github.com/AgentMaturity/AgentMaturityCompass), served at
agentmaturity.co.

## Preview it

The pages in this folder are plain HTML, CSS and JavaScript, but some files the pages load are added only by the
build. These include the local Swagger renderer, legacy fonts, Markdown renderer, guide sources and
HTML guides under `docs/read/`. Opened straight from this folder, the pages show fallback fonts and the docs app cannot
load. Preview a build instead:

```bash
node scripts/build-pages-site.mjs --out /tmp/amc-site   # the output folder must be empty or new
node scripts/check-website.mjs /tmp/amc-site
python3 -m http.server 8000 --directory /tmp/amc-site
```

Then open http://127.0.0.1:8000/.

## How it is published

`.github/workflows/pages.yml` runs the same build on every push to `main` that touches the site, the docs or the
source, and publishes the output to GitHub Pages. GitHub Pages serves `404.html` for any unknown address.
`netlify.toml` holds the same rule for a Netlify deploy: it has no catch-all rewrite.

## What lives where

- `look/` holds the shared frame, palette references and the local JetBrains Mono font. The system supplies the body font.
  `look/later.md` stays out of the build. `index.html` owns the home story.
- Run `node scripts/site/frame-pages.mjs` to update the shared header and footer in existing pages.
  `node scripts/site/pages.mjs` writes the installation, source and guides pages from current compiled code.
  `node scripts/site/seal.mjs` updates the signed example checker from the existing browser verifier.
- `node scripts/site/links.mjs` writes the card source, icon sources, error page and site map.
  The Pages build adds the public guides and specification to the map.
  `sh scripts/site/icons.sh` renders the local icons with librsvg and ImageMagick.
- `node scripts/gen-counts.mjs --check --website` checks the site after regenerating pages.
- `industry-packs.json` and the `station-*.html` pages are generated from the pack registry:
  `npm run gen-website-packs`. Do not edit them by hand.
- `changelog.html` gets each release's notes from `CHANGELOG.md`: `npm run gen:changelog-page`.
- `og-card.png` is rendered from `scripts/brand/og-card.html`: `npm run brand:render`.
- Console pictures in `img/` are taken by `npm run capture:site-shots`. The head of
  that script says how. They show made-up people and a stand-in AI, and README.md uses the same files.
