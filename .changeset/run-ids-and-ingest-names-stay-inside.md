---
"agent-maturity-compass": minor
---

Run ids and ingested file names now stay inside their own folders.

- A run id given to the strategy run, fleet lifecycle and runtime run routes and commands, and to the run link of a runtime firewall decision, must name a record inside that record type's own folder. Any other id is refused: the show routes and the strategy rollback answer 404, runtime run creation, run actions and event export answer 400, and a firewall decision whose run id leaves the folder is still returned but records no run event. An absolute run id that points outside its folder, which used to be placed inside the folder, is now refused; one that points inside the folder still resolves.
- A strategy rollback now restores or removes only the agent's own route file and copies only from the run's own saved previous route, whatever paths the run file records. A rollback also refuses, with 404, a run file whose recorded run id is not the one asked for. A run whose workspace was moved or copied therefore acts on the route file of the workspace it is in now.
- The evidence ingest route answers 400 with `filename must be a plain file name` when the file name is not one plain file name, and then makes no temporary folder and writes nothing. A file name that starts with a separator was accepted before and is refused now, as is a file name with a folder part, and an empty file name, a file name that is not text, and a file name that holds a null character or is longer than 255 bytes now get this 400 instead of a server error.
