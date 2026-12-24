// The settings page has more than settings: copies, a check of AMC, the way to the pages of the workspace. These are its
// parts. An area of AMC adds a file in parts/ and its name in the list below. Only people with an account see them.
//
//   id      its name, and the start of the names of its acts, for example "copies-measure"
//   group   where it stands (SETTING_GROUPS in src/settings/settingTypes.ts)
//   lines   (data, s) => [{ title, text, control, find, result }]. `find` holds more words for the search. `result` is what
//           the button found out: it stands in place of the text and is read aloud. `pro`: Simple leaves the line out
//   more    (data, s) => what stands below the lines, for example a table or a command
//   load    async (me) => data. AMC runs it when the part comes on the screen, and again when the person comes back.
//           Until it has answered `data` is undefined. An error becomes null: AMC cannot read it now
//   acts    what its buttons do (look/frame.js). note(api, id, patch) puts what an act found out beside the data
import { code } from "./parts/code.js";
import { copies } from "./parts/copies.js";
import { here } from "./parts/here.js";
import { holds } from "./parts/holds.js";
import { locks } from "./parts/locks.js";
import { mac } from "./parts/mac.js";
import { places } from "./parts/places.js";
import { requests } from "./parts/requests.js";
import { times } from "./parts/times.js";

export const PARTS = [copies, times, holds, locks, requests, mac, here, code, places];
export const partsFor = (me) => me.thisComputer ? [] : PARTS;
export const dataOf = (s, { id }) => s.data?.[id];
export const linesOf = (s, part) => part.lines(dataOf(s, part), s);
