# Untrusted-text scanner corpus

Each JSONL row contains an ID, a family, the scanner input kind, the exact text and the categories returned by the base scanner. The base revision is `bd1fe5503e5d728d5a344d10d0b52ae03c1ba89a`. Before changing scanner source, we ran both its compiled JavaScript and its TypeScript source over every row and checked that their category lists agreed.

The 192 positive controls in `indicators.jsonl` pair eight inert glossary, transcript or syntax examples with 24 representations. They exercise existing instruction, hidden-comment and MCP tool-steering patterns. The controls contain no command to execute, destination, secret, or request for a real tool. This suite measures recognition of the fixed indicators. The base recognized 48 of them.

The 326 negative controls in `benign.jsonl` have a source file and a 1-based line number. The base returned an empty array for every sample in all three scan modes (workspace instructions, skills and MCP descriptions). Most text is a literal excerpt of AMC documentation, source, tests or its pnpm lockfile. Six rows contain complete example README files. The remaining sources include the following.

- The two image data URIs contain the complete PNG bytes of their named repository assets in base64.
- The three minified JavaScript samples contain the named website modules processed with the installed esbuild 0.28.2 and its `minify: true` and `legalComments: "none"` options.
- Chinese and Hindi excerpts come from AMC's website translations. The Arabic, Greek and Russian excerpts come from the installed locale files of Zod 4.6.7, pinned in `pnpm-lock.yaml`. These 24 excerpts supplement AMC's own translated text. The Zod locale text is distributed under the [MIT license](https://opensource.org/license/mit), copyright 2025 Colin McDonnell.

Run the corpus through the normal scanner entry point with `npx vitest run tests/untrustedTextCorpus.test.ts`. A resource-limit finding cannot count as a recognized indicator. A resource-limit finding on a benign input counts as a false positive.
