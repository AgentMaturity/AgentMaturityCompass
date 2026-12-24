# Review pull requests on GitHub

Copy one file into your project, and each new pull request gets remarks on its lines, from the AI of your choice. The signed record of every
question lies beside them as a file.

> **Not tried on GitHub yet.** The two parts are tested on a computer, with a stand-in for the AI and for GitHub. Try them first in a project
> where nothing can go wrong, and pin a commit of AMC that you looked at.

## Set it up

1. Put the key of the AI into your project on GitHub: Settings, Secrets and variables, Actions.
2. Copy this file to `.github/workflows/amc-review.yml`. Put a commit of AMC in the two places `<reviewed-commit-sha>`.

```yaml
# Copy this file to .github/workflows/amc-review.yml in your project. Change the two lines that say so,
# and put a commit of AMC that you looked at into the two places <reviewed-commit-sha>.
name: AMC review
on:
  pull_request:
    types: [opened, reopened, ready_for_review]
permissions: {}
jobs:
  review:
    # This job holds the key of the AI. It can read the project and write nothing there.
    runs-on: ubuntu-latest
    timeout-minutes: 150
    permissions:
      contents: read
    outputs:
      sha256: ${{ steps.review.outputs.sha256 }}
    steps:
      - id: review
        uses: AgentMaturity/AgentMaturityCompass/amc-action/review@<reviewed-commit-sha>
        with:
          ai: anthropic/claude-opus-4-5 # Change this: the AI that reviews.
        env:
          AMC_CI_PROVIDER_KEY: ${{ secrets.ANTHROPIC_API_KEY }} # Change this: the name of its key in your project.
  comment:
    # This job writes the comments. It never sees the key.
    needs: review
    if: needs.review.outputs.sha256 != ''
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      pull-requests: write
    steps:
      - uses: AgentMaturity/AgentMaturityCompass/amc-action/review/comment@<reviewed-commit-sha>
        with:
          sha256: ${{ needs.review.outputs.sha256 }}
```

To review again after each push, add `synchronize` to `types`. Each review costs what the AI company asks for its questions, twelve at most.

| Input | Usual | What it does |
|---|---|---|
| `ai` | none | The AI, as `amc review --ai` takes it |
| `base-url` | empty | The address of your own AI server |
| `include-content` | `false` | `true` adds a page with the words of the change and of the AI to the files of the run. Everybody who may read the run can read them |
| `amc-version` | `local` | Builds AMC from the commit that you named. The release 1.1.1 has no `amc review` |

## What happens

**The first job reads.** It holds the key of the AI and may only read the project. It gets the change as text from GitHub, for exactly the two
commits of the pull request. It never checks out or starts anything of the change. [`amc review`](REVIEW.md) runs in an empty folder with a key made for this run.

**The second job writes.** It may write into pull requests and never sees the key of the AI. It checks the shape and the fingerprint of the
review and writes one review of the kind "comment". It cannot approve, and it never asks for changes. Words of the AI are written as text, so
they call nobody and make no link.

The first job turns red, and no comment is written, when the change is too long, when the AI does not answer, or when a file of the review
holds the key. When only some files could not be reviewed, the comment names them.

## A pull request from a copy of the project

GitHub gives no keys to a pull request from a fork. AMC says so in the run and reviews nothing. Do not change the workflow to
`pull_request_target`: it would hand your key to a run that a stranger started. AMC refuses it.

## Check a record

Download `amc-review` from the run and unpack it. The fingerprint stands in the comment:

```
amc session verify-export part-1.json --expect-monitor <fingerprint>
```

The record was signed with a key made for this run. It shows whether the file was changed afterwards. It does not show that the remarks are
right. `review.json` holds the remarks themselves. The records hold fingerprints of the words, and the words only with `include-content`.
