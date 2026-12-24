import type { Setting } from "../settingTypes.js";

export const LOOK_SETTINGS = {
  "look.theme": {
    group: "look", title: "Dark or light", help: "Choose the colours of AMC.", find: "theme color colour night day appearance", page: true, takesEffect: "now",
    control: { kind: "choice", values: { dark: "Dark", light: "Light", auto: "Like your computer" }, default: "auto" }
  },
  "look.text-size": {
    group: "look", title: "Text size", help: "Makes all of AMC larger or smaller. In a narrow window the text grows less, so that nothing is cut.",
    find: "zoom scale bigger smaller large small font letters eyes reading", page: true, takesEffect: "now",
    control: { kind: "choice", values: { "90": "90 per cent", "100": "100 per cent, the usual size", "110": "110 per cent", "125": "125 per cent", "150": "150 per cent" }, default: "100" }
  },
  "look.accent": {
    group: "look", title: "Colour of AMC", help: "Changes the green of buttons, light and marks. Amber still means wait, and red still means stop. Easy to tell apart uses blue for good, yellow for wait, and orange or brown for stop.",
    find: "accent theme color red green blind colour-blind daltonism", page: true, takesEffect: "now",
    control: { kind: "choice", values: { green: "Green", teal: "Teal", blue: "Blue", violet: "Violet", pink: "Pink", grey: "Grey", "tell-apart": "Easy to tell apart" }, default: "green" }
  },
  "look.depth": {
    group: "look", title: "How much you see", help: "Simple shows what you need now. Pro adds tables, files, commands and more settings.", find: "detail expert advanced depth", page: true, takesEffect: "now",
    control: { kind: "choice", values: { simple: "Simple", pro: "Pro" }, default: "simple" }
  },
  "look.letters": {
    group: "look", title: "Letters", help: "Letters with serifs have small feet, as in a printed book. Code keeps its own letters.",
    find: "font typeface serif reading", page: true, pro: true, takesEffect: "now",
    control: { kind: "choice", values: { auto: "Like your computer", serif: "With serifs" }, default: "auto" }
  },
  "look.own-letters": {
    group: "look", title: "A font of your own", help: "The name of a font on your computer, for example OpenDyslexic. AMC never loads a font from the web.",
    find: "font typeface dyslexia hyperlegible name", page: true, pro: true, takesEffect: "now",
    // The same signs as fontName in console/assets/pageTransition.js.
    control: { kind: "text", longest: 60, form: { pattern: "^[\\p{L}\\p{N} .-]*$", words: "Write the name of a font as your computer shows it." }, default: "" }
  },
  "look.contrast": {
    group: "look", title: "Stronger contrast", help: "Darker words on light, lighter words on dark, full lines and solid panels, in AMC alone.",
    find: "contrast eyes reading see accessibility", page: true, pro: true, takesEffect: "now",
    control: { kind: "choice", values: { auto: "Like your computer", always: "Always" }, default: "auto" }
  },
  "look.date-order": {
    group: "look", title: "Order of a date", help: "How the pages write a day. The month is always a word, or the year stands first. Signed records keep their exact world time.",
    find: "date day month year format american iso", page: true, pro: true, takesEffect: "now",
    control: { kind: "choice", values: { auto: "As on this computer", day: "24 December 2026", month: "December 24, 2026", year: "2026-12-24" }, default: "auto" }
  },
  "look.clock": {
    group: "look", title: "Clock", help: "How the pages write a time. They use the time zone of this computer.",
    find: "time hours am pm 12 24 format", page: true, pro: true, takesEffect: "now",
    control: { kind: "choice", values: { auto: "As on this computer", "24h": "24 hours, 18:13", "12h": "12 hours, 6:13 PM" }, default: "auto" }
  },
  "look.line-width": {
    group: "look", title: "Width of an answer", help: "How wide a chat is. Wide shows more of a table or of code at once. Narrow keeps lines short for the eye.",
    find: "line length column wide narrow chat code measure", page: true, pro: true, takesEffect: "now",
    control: { kind: "choice", values: { normal: "Normal", narrow: "Narrow", wide: "Wide" }, default: "normal" }
  },
  "look.density": {
    group: "look", title: "Lists and tables", help: "Tight shows more lines at once: records, runs, agents and every table. Buttons keep their size.",
    find: "density compact tight roomy rows spacing", page: true, pro: true, takesEffect: "now",
    control: { kind: "choice", values: { roomy: "Roomy", tight: "Tight" }, default: "roomy" }
  },
  "look.read-out": {
    group: "look", title: "What a screen reader says of an answer", help: "The whole answer when it is complete, each part as it comes, or one short sentence. Code is named and not spelled when you hear parts. A stop and a mistake are always said.",
    find: "voiceover nvda jaws aloud speech accessibility paragraphs", page: true, pro: true, takesEffect: "now",
    control: { kind: "choice", values: { whole: "The whole answer", parts: "Each part as it comes", there: "Only that it is there" }, default: "whole" }
  },
  "look.glass": {
    group: "look", title: "See-through panels", help: "Off makes the panels solid. Some people read that more easily.", find: "glass blur transparency transparent", page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  },
  "look.motion": {
    group: "look", title: "Pictures may move", help: "On follows your computer. Off stops all movement in AMC.", find: "motion animation reduce movement", page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  }
} as const satisfies Record<string, Setting>;
