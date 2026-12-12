# Docs surface register

Every Markdown file under `docs/` has one tier, recorded in [`docs-surface.json`](docs-surface.json) and checked by `npm run check:docs-drift` (`scripts/check-docs-surface.mjs`). The docs site publishes only the `guide` tier; start from [INDEX.md](INDEX.md).

| Tier | What it holds | Where it is set |
| --- | --- | --- |
| guide | Published user guides | `PUBLIC_DOC_IDS` in `website/docs/docs.js` |
| internal | Operator, marketing and planning material, never published | `INTERNAL_DOCS` in `website/docs/docs.js`, `docs/internal/`, `docs/content/` |
| reference | Contributor and deep reference kept in the repository, not on the site | `topLevelReference` and `directories` in `docs-surface.json` |
| record | Dated decisions, source reviews, catalog and program records | `docs/adr/`, `docs/source-reviews/`, `docs/council/`, `docs/catalog/`, `docs/program/`, `docs/research/` |
| archive | Historical files behind the archive banner, never evidence | [`docs/archive/`](archive/README.md) |

## Current counts

Generated; run `node scripts/check-docs-surface.mjs --write` after adding, moving or archiving a doc.

<!-- amc:docs-surface -->
| Tier | Markdown files |
| --- | --- |
| guide | 236 |
| internal | 36 |
| reference | 218 |
| record | 683 |
| archive | 41 |
| **total** | **1214** |
<!-- /amc:docs-surface -->

## Adding or retiring a doc

- **Prefer editing an existing guide.** A new top-level `docs/*.md` fails the check until it is published in `website/docs/docs.js` or listed in `topLevelReference`, so each new page is a deliberate choice.
- **One page per topic.** When two pages cover the same thing, merge the current facts into one and move the other to `docs/archive/` with the banner and a row in its README.
- **Records stay where they are.** Source reviews, ADRs and program files are not guides; link to them for provenance.
