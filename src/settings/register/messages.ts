import type { Setting } from "../settingTypes.js";

/** The news that a person can have sent to Slack, Teams or an own web address (src/integrations/personNews.ts). */
export const OUTSIDE_NEWS = { answers: "An answer is ready", questions: "A question waits for me", schedules: "Work by plan ended", tests: "A test by plan did not pass" } as const;

export const MESSAGE_SETTINGS = {
  "messages.answer-ready": {
    group: "messages", title: "Tell me when an answer is ready",
    help: "Your browser or the Mac app shows a notice. AMC must stay open there.",
    find: "notification notice alert done finished complete desktop", page: true, takesEffect: "now",
    control: { kind: "choice", values: { never: "Never", away: "When I am away", always: "Always" }, default: "away" }
  },
  "messages.needs-me": {
    group: "messages", title: "Tell me when an agent needs me",
    help: "Your browser or the Mac app shows a notice when an agent waits for your yes or no and AMC is not in front.",
    find: "notification notice alert approval permission waiting request", page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  },
  "messages.show-names": {
    group: "messages", title: "Show the name of the chat",
    help: "Only a name that you gave the chat. What you wrote and what the AI answered never stands in a notice.",
    careful: "Your computer keeps notices in a list. Others can read them there.",
    find: "notification notice title private hide", page: true, takesEffect: "now", pro: true,
    control: { kind: "switch", default: false }
  },
  "messages.progress": {
    group: "messages", title: "News during long work",
    help: "While an answer takes long and you are away, a notice says how long the AI works and how many steps it took. It names no file and no command, and no AI is asked for it. In quiet hours it does not come.",
    find: "progress status update long running task notification report steps", page: true, takesEffect: "now", pro: true,
    control: { kind: "choice", values: { never: "Never", "10m": "Every 10 minutes", "30m": "Every 30 minutes", "60m": "Every hour" }, default: "never" }
  },
  "messages.sound": {
    group: "messages", title: "A sound with each notice",
    help: "Your computer makes the sound. So its volume counts, and its silent mode.",
    find: "sound bell ring silent mute volume notification", page: true, takesEffect: "now", pro: true,
    control: { kind: "switch", default: false }
  },
  "messages.quiet": {
    group: "messages", title: "Quiet hours",
    help: "Notices wait until this time is over. Then one notice says how many there were. When somebody stops every agent, AMC still tells you.",
    careful: "A request that nobody answers in time ends without a yes.",
    find: "do not disturb night evening sleep pause mute notification", pro: true, page: true, takesEffect: "now",
    control: { kind: "text", longest: 11, default: "",
      like: "^(?:|(?!(.{5})-\\1$)(?:[01]\\d|2[0-3]):[0-5]\\d-(?:[01]\\d|2[0-3]):[0-5]\\d)$", example: "22:00-07:00" }
  },
  "messages.outside": {
    group: "messages", title: "Send my news to Slack or a web address",
    help: "Only about your own work, and only to the places that an owner opened for such news. AMC looks once a minute while it runs. A private chat brings no news.",
    careful: "Everybody who reads that place sees the name of the agent, the time and how it ended. It never holds your name, the name of the chat or a word of it.",
    find: "slack teams webhook discord notification outside phone away message push", pro: true, page: true, takesEffect: "now",
    control: { kind: "list", most: 4, longest: 9, default: [], values: OUTSIDE_NEWS }
  },
  "start.tips": {
    group: "look", title: "Tips",
    help: "One small tip a day at the end of Home, when nothing needs you. In the terminal, a line at the start of a chat when tool programs wait for you.",
    find: "tip hint help learn beginner home", page: true, takesEffect: "now", pro: true,
    control: { kind: "switch", default: true }
  },
  "start.page": {
    group: "computer", title: "The page AMC opens with",
    help: "When you start AMC or sign in. A page that needs an account opens Home until you have one. Until you choose, it is a new chat, and Home stays one press away.",
    find: "start home first page landing open launch begin", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { "new-chat": "A new chat", "last-chat": "The last chat", home: "Home", approvals: "Approvals", left: "The page I left" }, default: "new-chat" }
  }
} as const satisfies Record<string, Setting>;
