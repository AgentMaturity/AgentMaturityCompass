// Whether this browser shows notices of AMC. The choice belongs to the browser, so AMC can only ask for it and say what it is.
// The Mac app makes notices of its own and reads the choices of the account (scripts/desktop/StudioChoices.h).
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

const inApp = (me) => me.thisComputer
  ? { text: "Without an account the menu AMC, Notices counts, and not the choices here." }
  : { text: "The app tells you while it is open. macOS asks you once after you press Allow.", control: btn("Allow", { act: "mac-notices" }) };

export const notices = {
  id: "notices", group: "messages", everybody: true,
  lines: (_, { me }) => {
    if (me.userId === "local-demo") return [];
    if (macApp()) return [{ title: "Notices of the Mac app", ...inApp(me), find: "notification allow permission macos desktop" }];
    const [text, control] = STATES[permission()];
    return [{ title: "Notices in this browser", text, control, find: "notification allow blocked permission test desktop" }];
  },
  acts: {
    // The app answers with an error when macOS does not allow it, and that has the words for the person.
    async "mac-notices"(_, __, api) {
      try {
        await globalThis.webkit.messageHandlers.amcMac.postMessage({ name: "messages.allow", value: "on" });
        api.toast("Allowed. The app tells you when an answer is ready.");
      } catch (error) { api.toast(error?.message || "The app could not ask macOS.", { stay: true }); }
    }
  }
};
