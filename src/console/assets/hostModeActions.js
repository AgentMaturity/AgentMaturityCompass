/**
 * T-094: behind the host router (a /w/<id>/ console) Studio's score runs answer 404, because they would run with the one
 * environment every workspace shares. The console offers no button that can only fail and says where to run the score.
 */
export const HOST_MODE_SCORE_NOTE = "In host mode the score does not run from the console: run it from a terminal in the workspace folder.";

/**
 * In a /w/<id>/ console, swaps `button` for the note and returns true; elsewhere leaves it and returns false. The note
 * keeps the button's id, so a link that points at the button (first-use "score them") brings the user to the note.
 * The view-only demo session (user local-demo) also runs behind the router: there the button stays, greyed out, with
 * the demo's own view-only line. The flag is the session, not the workspace id: a real workspace may be named demo.
 */
export function replaceInHostMode(button, pathname, demoMode = false) {
  if (!button || demoMode || !String(pathname || "").startsWith("/w/")) return false;
  const note = button.ownerDocument.createElement("p");
  note.id = button.id;
  note.className = "muted";
  note.textContent = HOST_MODE_SCORE_NOTE;
  button.replaceWith(note);
  return true;
}
