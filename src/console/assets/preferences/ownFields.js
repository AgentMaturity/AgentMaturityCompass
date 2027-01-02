// The settings whose value is easier to change with something else than a text field (rows.js draws all the others):
// (one, name, off) => the control. name is the id for it, off says that this person cannot change the value.
import { quietFields } from "./quietHours.js";
import { shortcutList } from "./shortcuts.js";

export const OWN_FIELDS = { "keys.own": shortcutList, "messages.quiet": quietFields };
