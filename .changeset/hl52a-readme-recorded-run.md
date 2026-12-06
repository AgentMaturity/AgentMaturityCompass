---
"agent-maturity-compass": patch
---

The README's "Compliance evidence" paragraph quotes the 2026-10-11 recorded conformance runs with their own numbers (`Requirements: 163 total, PASS 0, FAIL 0, NOT_EVALUATED 163` for health and `Requirements: 92 total, PASS 0, FAIL 0, NOT_EVALUATED 92` for wealth) and links each output file and the runs folder. The two count markers that had been placed in that dated quote are removed, so regenerating the published counts no longer rewrites it. A new test checks that every code span in a README paragraph citing a recorded run file occurs in a file it links, and that no count marker sits in such a paragraph.
