---
"agent-maturity-compass": patch
---

The Docker sandbox now refuses an image value that is not a docker image reference. An image must start with a letter, a digit or `[` and hold only letters, digits, `.`, `_`, `-`, `/`, `:`, `@`, `[` and `]`. `amc sandbox run --image` and `POST /api/v1/sandbox/run` refuse any other value before any docker command runs, and `POST /api/v1/sandbox/run` and `POST /api/v1/sandbox/docker-args` answer 400 with the message `sandbox image must be a docker image reference`. Before this change the value was passed to docker unchecked. An image field that is left out or set to null still selects the default image.
