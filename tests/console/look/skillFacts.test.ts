import { expect, test } from "vitest";
import { accepted, addresses, heading, ordered, skillLink } from "../../../src/console/assets/skills/facts.js";

const ready = { state: "ready", name: "team:letter", start: "/team:letter", digest: "a".repeat(64) };
const waiting = { ...ready, state: "waiting", digest: "b".repeat(64) };
test("a usable original and its waiting copy stay separate and lead to the right version", () => {
  expect(ordered([ready, waiting])).toEqual([waiting, ready]);
  expect(skillLink(waiting)).toBe("./skills?skill=team%3Aletter&digest=" + "b".repeat(64));
  expect(heading([]).title).toBe("No skills yet.");
  expect(heading([waiting, ready]).next).toBe("One waits for your reading.");
  expect(heading([waiting, waiting]).next).toBe("Two wait for your reading.");
  expect(heading([ready]).next).toContain("Type /");
  expect(heading([{ ...ready, state: "changed" }]).next).toBe("One was stopped.");
  expect(heading([{ ...ready, state: "refused" }]).title).toBe("No skill is in use.");
});
test("a working skill need not have been accepted, and no addresses seen is a limited claim", () => {
  expect(accepted(ready, "me", 0)).toBe("");
  expect(accepted({ acceptedBy: "<b>", acceptedAt: null }, "me", 0)).toBe("Accepted by <b>.");
  expect(accepted({ acceptedBy: "Jo", acceptedUser: "me", acceptedAt: "2026-02-01T12:00Z" }, "me", 0)).toContain("You accepted it on 1 February 2026");
  expect(addresses(null)).toEqual(["AMC could not check the addresses."]);
  expect(addresses({ web: [], mail: [], more: 0, leftOut: [] })).toEqual(["AMC saw no web or email addresses."]);
});

import { draftOf, issueWith, personal, slug } from "../../../src/console/assets/skills/draft.js";

test("make the draft only from the selected answer and catch private details across all fields", () => {
  const draft = draftOf({ title: "Weekly Review", you: "Summarise these.", say: "1. Read.\n2. Write." });
  expect(draft).toEqual({ name: "Weekly Review", about: "Summarise these.", steps: ["Read.", "Write."] });
  expect(slug(" Héllo <b>!")).toBe("hello-b");
  expect(slug("🌱")).toBe("");
  expect(issueWith(draft, [{ name: "WEEKLY-REVIEW", state: "ready" }])).toContain("already");
  expect(issueWith(draft, [])).toBe("");
  expect(personal("Tell Rosa", ["rosa.lind"])[0]?.word).toBe("Rosa");
  expect(personal("Dr West, 17 Elm Street, a@example.org, 1234567", []).map(h => h.reason))
    .toEqual(["This names a person.", "This is an address.", "This is a mail address.", "This is a long number."]);
});

import { findings, restrictions } from "../../../src/console/assets/skills/facts.js";
test("addresses, unreadable files and restrictions keep the limits of a review visible", () => {
  expect(addresses({ web: [{ new: true, address: "example.org" }], mail: [], more: 1, before: "unknown", leftOut: ["file"] }))
    .toEqual(["New address · example.org", "1 more not shown.", "AMC cannot compare with the addresses from before.", "AMC could not look inside file."]);
  expect(findings({ found: "Look.", files: [{}, { path: "closed", kind: "binary" }] }))
    .toEqual(["Look.", "closed · AMC could not look inside."]);
  expect(restrictions({ closedTools: ["edit"], onlyAfterFiles: ["*.md"], onlyWhenYouAsk: true, notInTheMenu: true }))
    .toEqual(["Closed for the rest of this chat, including helpers · edit", "Only after opening files that match *.md", "Only you can start it.", "It stays out of the menu."]);
});

import { newView } from "../../../src/console/assets/skillForm.js";
import { password } from "../../../src/console/assets/skills/view.js";

test("a verified chat suggests an editable skill and previews the actual file", () => {
  const source = { firstQuestion: "Weekly Notes\nPrivate context", lastAnswer: "Read <img>.\nPay $5." };
  const draft = draftOf(source);
  expect(draft).toEqual({ name: "weekly-notes", about: "Weekly Notes", whole: true, steps: ["Read <img>.\nPay $5."] });
  const view = String(newView({ draft, people: [], skills: [], source: { say: source.lastAnswer } }));
  expect(view).toContain("The whole text.");
  expect(view).toContain("Add a blank");
  expect(view).toContain("Use this when");
  expect(view).toContain("For example: I need my weekly note.");
  expect(view).toContain("A future chat may send them to an AI.");
  expect(view).toContain("<details><summary>The exact file</summary>");
  expect(view).toContain('---\nname: weekly-notes\ndescription: &quot;Weekly Notes&quot;\n---\nRead &lt;img&gt;.\nPay \\$5.\n');
  expect(String(password("keep", draft.name))).toContain("Keep and accept");
});
