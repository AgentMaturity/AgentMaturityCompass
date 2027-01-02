import type { Setting } from "../settingTypes.js";

/**
 * They count for people who sign in with a password. src/auth/signInTime.ts and src/auth/sessionRecords.ts read the first
 * two. The other three are read by the pages of the person only (src/console/assets/look/kit.js), never where others see somebody.
 */
export const ACCOUNT_SETTINGS = {
  "account.sign-in-hours": {
    group: "account", title: "Stay signed in", help: "After this time AMC asks for your password again. A change counts from your next sign-in.",
    find: "session timeout expire log out login hours days week month remember me", takesEffect: "now",
    control: { kind: "choice", values: { 1: "1 hour", 4: "4 hours", 8: "8 hours", 24: "1 day", 168: "7 days", 720: "30 days" }, default: "8" }
  },
  "privacy.lock-after": {
    group: "account", title: "Lock after", help: "AMC locks this browser when nobody types or moves the mouse for this long. Your password opens it again. Your AIs go on working.",
    careful: "Somebody who can open the files of this computer can still read them. Use the lock of your computer too. Whoever types amc in a terminal here can still open the chats by a link.",
    find: "lock screen idle away timeout privacy", page: true, takesEffect: "now",
    control: { kind: "choice", values: { never: "Never", 5: "5 minutes", 15: "15 minutes", 60: "1 hour" }, default: "never" }
  },
  "account.shown-name": {
    group: "account", title: "Your shown name", help: "AMC greets you with this name. Only you see it. Other people and all records show your name for signing in.",
    find: "display name nickname call me greeting profile", page: true, pro: true, takesEffect: "now",
    control: { kind: "text", longest: 40, name: true, default: "" }
  },
  "account.letters": {
    group: "account", title: "Your letters", help: "One or two letters stand in your round sign at the top. Without them AMC takes the first letters of your name.",
    find: "initials avatar picture profile", page: true, pro: true, takesEffect: "now",
    control: { kind: "text", longest: 2, name: true, default: "" }
  },
  "account.colour": {
    group: "account", title: "Your colour", help: "The colour of your round sign. Only you see it.",
    find: "color avatar picture profile", page: true, pro: true, takesEffect: "now",
    control: { kind: "choice", values: { name: "From your name", green: "Green", blue: "Blue", violet: "Violet", pink: "Pink", orange: "Orange", yellow: "Yellow" }, default: "name" }
  }
} as const satisfies Record<string, Setting>;
