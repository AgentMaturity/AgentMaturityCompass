---
"agent-maturity-compass": patch
---

Record ids given to the evidence, lifecycle, fixer, trace index, import, exploit scope and exploit proof routes and commands must now name a record inside its own folder. An id that would lead outside that folder is refused before anything is read, written or removed. The routes that look a record up answer 404 for it; the routes that write answer with their usual error. Ids that name a record inside its folder load as before.

The dashboard server now serves only regular files inside its folder. It answers 404 for a folder, for a link to a file outside its folder and for a path it used to answer with the index page, and 400 for a malformed address. Such a request no longer stops the server, and a file that cannot be read ends only that response.
