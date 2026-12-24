# AMC review for pull requests

An AI looks for mistakes in each new pull request. The remarks stand on its lines, and the signed record of every question lies in the run as a file.

Copy [`workflow.yml`](workflow.yml) to `.github/workflows/amc-review.yml` in your project, and change the lines that say so. The guide is
[Review pull requests on GitHub](../../docs/GITHUB_REVIEW.md).

| File | What it does |
|---|---|
| `workflow.yml` | The file to copy: one job that reads and holds the key, one that writes and does not |
| `action.yml`, `run-review.mjs` | The first job: get the change as text, ask the AI with `amc review`, keep the review and its records |
| `comment/action.yml`, `post-review.cjs` | The second job: check the review and write it as one comment review |
