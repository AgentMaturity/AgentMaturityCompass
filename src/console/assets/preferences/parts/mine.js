// Everything of the person as one file. Only somebody who may chat has chats to take along, and the address answers nobody else.
import { apiDownload } from "../../api.js";
import { btn, cmd } from "../../look/kit.js";
import { note } from "./note.js";

const chats = ({ me }) => ["OWNER", "OPERATOR"].some((role) => me.roles?.includes(role));

export const mine = {
  id: "mine", group: "privacy",
  lines: (data, s) => !chats(s) ? [] : [{ title: "Take your things with you", text: "Saves your chats, the sentences about you and your settings as one file.", result: data?.said,
    control: btn("Save my things", { act: "mine-ask" }), find: "export download data zip gdpr copy move leave takeout backup" }],
  more: (_, s) => chats(s) && cmd("amc me save", "The same in the terminal."),
  acts: {
    "mine-ask": (_, __, api) => api.ask("Save your things?", "The file holds every word of your chats, and it is not locked. Whoever gets it can read it. With many chats this takes a while.",
      [btn("Cancel", { act: "amc-shut" }), btn("Save the file", { act: "mine-save", go: true })]),
    async "mine-save"(_, __, api) {
      api.ask("Save your things?", "One moment. AMC checks the record of each chat.", "");
      let said;
      try { said = `“${await apiDownload("/api/v1/chats/take-out")}” lies with your downloads. The file read-me.txt in it says what is not there.`; }
      catch (error) { said = `AMC saved nothing. ${error.message}`; }
      api.shut();
      note(api, "mine", { said });
    }
  }
};
