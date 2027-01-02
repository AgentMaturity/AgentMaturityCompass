// Which folders of this computer AMC trusts. They have a page of their own.
import { btn } from "../../look/kit.js";

export const code = {
  id: "code", group: "computer",
  lines: () => [{ title: "Folders", text: "Which folders AMC trusts on this computer.", control: btn("Open", { to: "./folders" }), find: "trust folder workspace project instructions skills look only open another" }]
};
