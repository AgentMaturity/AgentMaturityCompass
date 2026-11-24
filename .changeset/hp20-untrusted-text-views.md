---
"agent-maturity-compass": patch
---

The native agent checks workspace instructions, skill files and MCP descriptions for disguised forms of the phrases it already flags. This includes common look-alike letters, separated letters, digit substitutions and two layers of supported encodings. Review output and signed findings identify the source line, matching view and rule. A scan that reaches a work limit reports the unfinished view.

The sdk-api finding type adds optional `view` and `patternId` fields. Existing findings with only a category and line remain readable.
