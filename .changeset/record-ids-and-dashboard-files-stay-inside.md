---
"agent-maturity-compass": minor
---

Record ids given to the evidence, lifecycle, fixer, trace index, import, exploit scope and exploit proof routes and commands, and the episode selector given to the reasoning memory writeback, must now name a record inside its own folder. An id that would lead outside that folder is refused before any record is read, written or removed. The routes that look a record up answer 404 for it; the routes that write answer with their usual error. Ids that name a record inside its folder load as before, except that an id beginning with a slash is now refused instead of being read as a name inside the folder. Exploit confirmation scopes saved under such an id can still be loaded by the id without the slash.

The dashboard server now serves only regular files inside its folder. It answers 404 for a folder and for a link to a file outside its folder, which it used to follow, and 400 for a malformed address. Such a request no longer stops the server, and a file that cannot be read ends only that response.
