// How a page of the new look writes HTML. A value is escaped, unless `html` itself made it:
//
//   html`<p title="${title}">${text}</p>`                                   both are escaped
//   html`<ul>${rows.map((row) => html`<li>${row.name}</li>`)}</ul>`         a list is joined
//   html`<a href="./chat" ${now && html`aria-current="page"`}>Chat</a>`     null, undefined and false give nothing
//
// A hole is for text, or for a value between double quotes. Never put data into a tag name, an attribute name, an
// attribute without quotes, a <style> or a <script>. A link goes through address() in kit.js. false gives nothing, so
// write aria-pressed="${String(on)}".

/** The texts of the results that `html` made. Nobody else can add one, so data cannot pass for a result. */
const texts = new WeakMap();

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function piece(value) {
  if (value === null || value === undefined || value === false) return "";
  if (Array.isArray(value)) return value.map(piece).join("");
  return texts.get(value) ?? String(value).replace(/[&<>"']/g, (sign) => ENTITIES[sign]);
}

/**
 * @typedef {{ readonly toString: () => string }} Html
 * @param {TemplateStringsArray} strings
 * @param {...unknown} values
 * @returns {Html}
 */
export function html(strings, ...values) {
  const text = strings.reduce((sum, part, at) => sum + piece(values[at - 1]) + part);
  const result = Object.freeze({ toString: () => text });
  texts.set(result, text);
  return result;
}

/**
 * Puts a result of `html` into an element, in place of what stood there. Use it to change one part of a page.
 * @param {Element} element
 * @param {Html} content
 */
export function fill(element, content) {
  if (!texts.has(content)) throw new TypeError("fill() takes only what html`…` returned.");
  element.innerHTML = texts.get(content);
}
