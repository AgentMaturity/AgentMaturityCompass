import { expect, it } from "vitest";
import { clientServerNames, clientServersSentence } from "../src/acp/acpClientServers.js";

it("keeps only the names of an editor's servers, each on one line, and says what to do", () => {
  const names = clientServerNames([{ name: "github", url: "https://private.example", headers: [{ name: "K", value: "private" }] }, { name: "files\nrm \u001b[31m" }, { name: " " }, null]);
  expect(names).toHaveLength(4);
  expect(names[0]).toBe("github");
  expect(names.join("|")).not.toMatch(/private|\n|\u001b/);
  expect(names.slice(2)).toEqual(["without a name", "without a name"]);
  expect(clientServersSentence(["github", "files"])).toBe("AMC did not start 2 servers of your editor: `github`, `files`. AMC uses only servers that somebody here has reviewed. Add them in AMC under Connections.");
  expect(clientServerNames(undefined)).toEqual([]);
  expect(clientServerNames(Array.from({ length: 500 }, () => ({ name: "x".repeat(500) }))).join("").length).toBeLessThan(2_000);
});
