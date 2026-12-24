import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sessionChanges } from "../src/session/sessionRewindChanges.js";
import { chatChanges } from "../src/studio/chatChanges.js";
import { filesFolder, inOut, type FilesFolder } from "./helpers/chatWithFiles.js";

/** What the page Changes shows, read from the signed record of a chat. The route around it: tests/changesRouter.test.ts. */
let folder: FilesFolder;
beforeAll(() => { folder = filesFolder(); writeFileSync(folder.out("note.txt"), "a\n"); }, 60_000);
afterAll(() => { folder.close(); });

it("gives each answer the number of its question on the page, also in a copy whose first questions have no turn", async () => {
  const old = await folder.chat([["fs.read", { path: inOut("note.txt") }], ["fs.write", { path: inOut("first.txt"), content: "1\n" }]]);
  const copy = await folder.chat([["fs.write", { path: inOut("second.txt"), content: "2\n" }]], old);
  const page = (message?: number) => chatChanges(folder.workspace, { sessionId: copy, agentId: "default", pendingTurn: false } as never, message);
  expect(sessionChanges(folder.workspace, copy).files.map(({ path, answers }) => [path, answers])).toEqual([[inOut("second.txt"), [1]]]);
  expect(page(3)).toMatchObject({ answer: 3, files: [{ path: inOut("second.txt"), answers: [3] }], facts: [{ answer: 3, provider: "stub" }] });
  expect(page().files.map(({ answers }) => answers)).toEqual([[3]]);
  expect([page(1).files, page(2).files]).toEqual([[], []]);
  expect(() => page(4)).toThrow("This chat has no answer 4. Open the chat again.");
}, 120_000);
