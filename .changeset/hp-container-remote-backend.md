---
"agent-maturity-compass": minor
---

Container backend for the native shell's remote execution seam (HP-17). Setting `remote.backend: container` with a
`remote.container` block (the absolute path of docker or podman, and an image pinned by digest) in the signed tools
policy runs each admitted shell command in a local container with fixed flags: no network, a read-only root, all
capabilities dropped, no new privileges, a non-root user, and process, memory and CPU limits. AMC never pulls images.
The receipt records the program, its version, the image and the exact arguments, and stays a claim that AMC did not
prove. Workspaces that do not set it are unchanged. Implemented but not tested; it has never been run against a real
container runtime. See docs/REMOTE_EXECUTION_SEAM.md.
