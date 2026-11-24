"use strict";

// Encode punctuation before Markdown parses it. Show controls and bidi marks as literal text.
function escapeMarkdown(value) {
  return Array.from(String(value ?? ""), (character) => {
    const codePoint = character.codePointAt(0);
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(character)) {
      return "\\u" + codePoint.toString(16).padStart(4, "0");
    }
    return /[\p{L}\p{M}\p{N} ]/u.test(character) ? character : `&#${codePoint};`;
  }).join("");
}

module.exports = { escapeMarkdown };
