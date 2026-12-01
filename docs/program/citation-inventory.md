# G9 release citation inventory

After `pnpm run build`, run `npm run check:citation-inventory -- --json` to obtain the release inventory. Each row identifies the shipped surface and assertion, then either points to a stable source record or explains why it remains unresolved. Inventory resolution is source traceability, not expert approval or deployment applicability.

- Station categories and pack classifications, both EU AI Act classifiers and their roadmap are unresolved for deployment applicability. Their text remains advisory until C2 reviews it.
- Audit anchors, legacy crosswalks, framework exports and built-in mapping references do not establish compliance coverage. A framework ID only resolves when its title matches the pinned source. An anchor's source match does not establish that a questionnaire control covers it. C3 owns the outstanding framework and instrument review.
- Station question and rubric citations are reference text, not evidence. Self-reported maturity is derived from answers and weights, never from a reference match or from the number of citations.
- Catalog citations use the existing citation validator and currency boundary. A source-resolved catalog citation still does not promote a control: the catalog's digest-bound review, currency and evidence gates remain authoritative.

CI compares enumerated assertions to `scripts/citation-inventory-lock.json`. A missing, added or edited assertion fails the inventory gate, including changes that keep the same row count. Review the JSON rows and their dispositions before updating the affected lock entries from `npm run check:citation-inventory -- --print-lock`; the command does not write the lock or the citation lint baseline. Run `npm run check:citations`, `npm run check:catalog-currency` and `npm run check:regulatory-currency` as well. Inventory approval cannot waive any of those gates.
