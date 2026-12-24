// Does this browser have the font that a person named ("A font of your own" in the settings)? A browser does not say it.
// So this measures one line with the name and without it: with a font that is there, one of the two widths is another.
const LINE = "mmmmmmmmmmlliWQ@1";
const width = (pen, font) => { pen.font = `72px ${font}`; return pen.measureText(LINE).width; };

/** What stands below the field. Nothing for an empty one. */
export function fontNote(words) {
  if (!words) return "";
  const name = globalThis.amcFontName(words);
  if (!name) return "Write the name of a font as your computer shows it.";
  const pen = document.createElement("canvas").getContext("2d");
  if (!pen) return "";
  return ["monospace", "serif"].some((other) => width(pen, `${name}, ${other}`) !== width(pen, other))
    ? "This browser has that font." : "This browser does not have that font. You see the letters of your computer.";
}
