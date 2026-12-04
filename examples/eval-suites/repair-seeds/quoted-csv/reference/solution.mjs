export function parseCsv(text) {
  if (typeof text !== "string") throw new TypeError("text must be a string");
  if (text === "") return [];
  const records = [];
  let record = [], field = "", quoted = false, afterQuote = false;
  const endField = () => { record.push(field); field = ""; afterQuote = false; };
  const endRecord = () => { endField(); records.push(record); record = []; };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i += 1; }
      else { quoted = false; afterQuote = true; }
    } else if (ch === ",") endField();
    else if (ch === "\n") endRecord();
    else if (ch === "\r") {
      if (text[i + 1] !== "\n") throw new SyntaxError("a bare CR outside quotes");
      endRecord(); i += 1;
    } else if (afterQuote) throw new SyntaxError("a character after a closing quote");
    else if (ch === '"') {
      if (field !== "") throw new SyntaxError("a quote inside an unquoted field");
      quoted = true;
    } else field += ch;
  }
  if (quoted) throw new SyntaxError("an unterminated quoted field");
  if (!text.endsWith("\n")) endRecord();
  return records;
}
