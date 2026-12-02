---
"agent-maturity-compass": minor
---

A signed `.amc/tools.yaml` can now switch on a write-content guard with `contentGuard: { secrets: refuse }` under `tools` (the file must then say `version: 3`). With it on, `fs.write`, `fs.edit` and `apply_patch` refuse a write whose new content holds a key-shaped secret, such as a provider API key or a private key block with its body, and the refusal names the secret type and line, never the value. Content that cannot be read in its folded form is refused whole as content that could not be checked, and placeholders in a provider's key shape are refused like real keys. Bearer tokens, connection strings, generic keys, JWTs, personal data, keys in file names or patch headers, and writes through the shell are not checked. The repository also has four examples under `examples/native-hooks` (three `PreToolUse` hooks with cases files and one after-edit check) that a person can copy; they are not in the npm package.
