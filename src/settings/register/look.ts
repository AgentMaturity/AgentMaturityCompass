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
  "look.glass": {
    group: "look", title: "See-through panels", help: "Off makes the panels solid. Some people read that more easily.", find: "glass blur transparency transparent", page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  },
  "look.motion": {
    group: "look", title: "Pictures may move", help: "Off stops movement in AMC. Your computer can also turn movement off.", find: "motion animation reduce movement", page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  }
} as const satisfies Record<string, Setting>;
