import type { Setting } from "../settingTypes.js";

/** They count for people who sign in with a password. src/auth/signInTime.ts and src/auth/sessionRecords.ts read them. */
export const ACCOUNT_SETTINGS = {
  "account.sign-in-hours": {
    group: "account", title: "Stay signed in", help: "After this time AMC asks for your password again. A change counts from your next sign-in.",
    find: "session timeout expire log out login hours", takesEffect: "now",
    control: { kind: "choice", values: { 1: "1 hour", 4: "4 hours", 8: "8 hours", 24: "1 day" }, default: "8" }
  },
  "privacy.lock-after": {
    group: "account", title: "Lock after", help: "AMC locks this browser when nobody types or moves the mouse for this long. Your password opens it again. Your AIs go on working.",
    careful: "Somebody who can open the files of this computer can still read them. Use the lock of your computer too. Whoever types amc in a terminal here can still open the chats by a link.",
    find: "lock screen idle away timeout privacy", page: true, takesEffect: "now",
    control: { kind: "choice", values: { never: "Never", 5: "5 minutes", 15: "15 minutes", 60: "1 hour" }, default: "never" }
  }
} as const satisfies Record<string, Setting>;
