// The settings page has more than settings: copies, a check of AMC, the way to the pages of the workspace. These are its
// parts. An area of AMC adds a file in parts/ and its name in the list below. Without an account a person sees only the parts with `everybody: true`.
//
//   id      its name, and the start of the names of its acts, for example "copies-measure"
//   everybody   true when it also counts for a person without an account
//   group   where it stands (SETTING_GROUPS in src/settings/settingTypes.ts)
//   first   true when it stands above the settings of its group
//   lines   (data, s) => [{ title, text, control, find, result }]. `find` holds more words for the search. `result` is what
//           the button found out: it stands in place of the text and is read aloud. `pro`: only with Pro, or when found
//   more    (data, s) => what stands below the lines, for example a table or a command
//   load    async (me) => data. AMC runs it when the part comes on the screen, and again when the person comes back.
//           Until it has answered `data` is undefined. An error becomes null: AMC cannot read it now
//   here    (data) => false when there is nothing to show. Then neither the part nor its group stands on the page. It
//           needs early: true, so that AMC reads the data before it draws the page
//   acts    what its buttons do (look/frame.js). note(api, id, patch) puts what an act found out beside the data
import { changes } from "./parts/changes.js";
import { code } from "./parts/code.js";
import { commitName } from "./parts/commitName.js";
import { copies } from "./parts/copies.js";
import { devices } from "./parts/devices.js";
import { fence } from "./parts/fence.js";
import { helpers } from "./parts/helpers.js";
import { here } from "./parts/here.js";
import { holds } from "./parts/holds.js";
import { locks } from "./parts/locks.js";
import { leaves } from "./parts/leaves.js";
import { mac } from "./parts/mac.js";
import { mine } from "./parts/mine.js";
import { models } from "./parts/models.js";
import { month } from "./parts/month.js";
import { network } from "./parts/network.js";
import { organisation } from "./parts/organisation.js";
import { moving } from "./parts/moving.js";
import { notices } from "./parts/notices.js";
import { outside } from "./parts/outside.js";
import { places, tools } from "./parts/places.js";
import { programs } from "./parts/programs.js";
import { requests } from "./parts/requests.js";
import { rules } from "./parts/rules.js";
import { sets } from "./parts/sets.js";
import { signing } from "./parts/signing.js";
import { stranger } from "./parts/stranger.js";
import { times } from "./parts/times.js";
import { told } from "./parts/told.js";

export const PARTS = [told, leaves, mine, rules, fence, stranger, organisation, changes, signing, copies, times, holds, locks, requests, helpers, programs, mac, here, network, devices, models, month, tools, commitName, code, outside, notices, places, sets, moving];
/** The parts that a person sees now. */
export const partsFor = ({ me, data }) => PARTS.filter((part) => (!me.thisComputer || part.everybody) && (!part.here || part.here(data?.[part.id])));
/** What the page has to know before it can say which parts there are. */
export const EARLY = PARTS.filter((part) => part.early);
export const dataOf = (s, { id }) => s.data?.[id];
export const linesOf = (s, part) => part.lines(dataOf(s, part), s);
