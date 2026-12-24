// Whether this browser shows notices of AMC. The choice belongs to the browser, so AMC can only ask for it and say what it is.
import { btn } from "../../look/kit.js";
import { BLOCKED, permission } from "../../look/notices.js";
import { macApp } from "../../look/parts/account.js";

const STATES = {
  granted: ["Allowed. Notices come while a page of AMC is open in this browser.", btn("Send me a test", { act: "amc-notices-test" })],
  default: ["Not asked yet. Your browser asks you after you press Allow.", btn("Allow", { act: "amc-notices" })],
  denied: [`Blocked. ${BLOCKED}`],
  insecure: ["Browsers allow notices only on this computer or over https."],
  none: ["This browser cannot show notices of AMC."]
};

export const notices = {
  id: "notices", group: "messages", everybody: true,
  lines: (_, { me }) => {
    if (macApp() || me.userId === "local-demo") return [];
    const [text, control] = STATES[permission()];
    return [{ title: "Notices in this browser", text, control, find: "notification allow blocked permission test desktop" }];
  }
};
