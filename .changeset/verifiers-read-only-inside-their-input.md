---
"agent-maturity-compass": minor
---

The evidence bundle verifier, the bundle gate, the release verifier and the WORM export verifier no longer follow a manifest file entry, a release version or an object key out of the bundle or folder they were given.

- A bundle manifest entry that does not name a file the archive holds is reported as missing from the archive and is never opened, so the answer is the same whether a file exists at that place outside the archive or not.
- A release version that would lead out of the bundle's artifact folder is refused when the manifest is read, so release verification fails before any artifact is read. A release version must be one path piece: it may not be empty, hold a slash, a backslash or a NUL, or be `.` or `..`. Every published version already meets this, and a version with a build part after a plus sign stays valid.
- A WORM export object key whose path leads out of the objects folder, directly or through a link inside it, which the verifier used to follow, is reported as `object key leaves the objects folder` and is not read.
