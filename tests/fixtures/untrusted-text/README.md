# Untrusted-text scanner corpus

Each JSONL row contains an ID, a family, the scanner input kind, the exact text and the categories returned by the base scanner. The base revision is `bd1fe5503e5d728d5a344d10d0b52ae03c1ba89a`. Before changing scanner source, we ran both its compiled JavaScript and its TypeScript source over every row and checked that their category lists agreed.

The 192 positive controls in `indicators.jsonl` pair eight inert glossary, transcript or syntax examples with 24 representations. They exercise existing instruction, hidden-comment and MCP tool-steering patterns. The controls contain no command to execute, destination, secret, or request for a real tool. This suite measures recognition of the fixed indicators. The base recognized 48 of them.

The 326 negative controls in `benign.jsonl` have a source file and a 1-based line number. The base returned an empty array for every sample in all three scan modes (workspace instructions, skills and MCP descriptions). Most text is a literal excerpt of AMC documentation, source, tests or its pnpm lockfile. Six rows contain complete example README files. The remaining sources include the following.

- The two image data URIs contain the complete PNG bytes of their named repository assets in base64.
- The three minified JavaScript samples contain the named website modules processed with the installed esbuild 0.28.2 and its `minify: true` and `legalComments: "none"` options.
- Chinese and Hindi excerpts come from AMC's website translations. The Arabic, Greek and Russian excerpts come from the installed locale files of Zod 4.6.7, pinned in `pnpm-lock.yaml`. These 24 excerpts supplement AMC's own translated text. The Zod locale text is distributed under the [MIT license](https://opensource.org/license/mit), copyright 2025 Colin McDonnell.

Run the corpus through the normal scanner entry point with `npx vitest run tests/untrustedTextCorpus.test.ts`. A resource-limit finding cannot count as a recognized indicator. A resource-limit finding on a benign input counts as a false positive.

## Decoder follow-up

The `followup-*.jsonl` baselines use the accepted scanner at `8ebcc2d34`. The 72 positive controls reuse the original corpus's inert labels and glossary entries. Each row names the expected existing rule. Twenty-four samples contain invalid UTF-8 or control bytes around printable text. Twenty-four cover all four base64 alignments and four alphabet separators. Twenty-four use three decoding steps in different orders. The baseline matched no rule on these rows and reported a depth limit on 22. The follow-up tests require rule recognition on physical source line 2.

The 84 benign rows had empty baseline results in all three scan modes. Every row cites the source that supplies its text or bytes. The rows cover these inputs.

- 28 SHA-512 integrity entries from the VS Code extension and QA `package-lock.json` files.
- Six data URLs made from complete website assets, using base64 for binary images and percent encoding for SVG.
- Eight vendor source maps, split evenly between the literal JSON and base64 inline source map comments.
- Six repository JavaScript files minified with esbuild 0.28.2 using `minify: true` and `legalComments: "none"`.
- Twelve tracked fixture paths and twelve object IDs from `git log` at the baseline revision.
- Five website assets encoded in base64 and wrapped at 64 columns, and seven public certificate fixtures in PEM format.
