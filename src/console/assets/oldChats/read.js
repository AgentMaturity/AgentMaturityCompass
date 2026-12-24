// Reads chats out of a file of another program: Claude Code, Codex, pi, ChatGPT or Claude on the web. The page and the
// terminal use the same reader. It opens no path and no address that stands in a file, and keeps only what was said.
export const PROGRAMS = { "claude-code": "Claude Code", codex: "Codex", pi: "pi", chatgpt: "ChatGPT", claude: "Claude" };
/** The most that AMC keeps of one chat, in bytes. The beginning of a longer one stays in the other program. */
export const MOST_BYTES = 700_000;
const LONGEST_TITLE = 100, LONGEST_NAME = 200;

const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);
const list = value => Array.isArray(value) ? value.filter(isObject) : [];
const string = value => typeof value === "string" ? value : "";
const sizeOf = value => new TextEncoder().encode(JSON.stringify(value)).length;
const time = value => typeof value === "number" ? value * 1000 : Date.parse(string(value));
const said = content => typeof content === "string" ? content
  : list(content).filter(({ type }) => ["text", "input_text", "output_text"].includes(type)).map(({ text }) => string(text)).filter(Boolean).join("\n\n");
/** Lines that a program wrote in the name of the person. */
const byProgram = text => /^\s*(?:<(?:command-|local-command-|system-reminder|environment_context|user_instructions|permissions|turn_aborted|task-notification)|Caveat: The messages below|\[Request interrupted|# AGENTS\.md instructions)/.test(text);

/** From the last entry up to the first one: the other branches are earlier tries. */
function branch(byId, last, parentOf) {
  const way = [];
  for (let id = last; byId.has(id) && !way.includes(byId.get(id)) && way.length < 20_000; id = parentOf(byId.get(id))) way.push(byId.get(id));
  return way.reverse();
}

/** One chat in the shape that AMC keeps, or nothing when nobody said a word in it. */
function chat(program, { source, title, folder, times }, said) {
  let turns = [];
  for (const { who, text } of said) {
    if (!text.trim() || (who === "you" && byProgram(text))) continue;
    const last = turns.at(-1);
    if (last?.who === who) last.text += `\n\n${text.trim()}`; else turns.push({ who, text: text.trim() });
  }
  if (!string(source) || !turns.some(({ who }) => who === "you")) return [];
  const first = turns.find(({ who }) => who === "you").text, all = turns.length;
  const sizes = turns.map(sizeOf);
  let size = sizes.reduce((sum, one) => sum + one, 0), from = 0;
  while (size > MOST_BYTES && from < turns.length - 1) size -= sizes[from++];
  turns = turns.slice(from);
  if (size > MOST_BYTES) turns = [{ ...turns[0], text: turns[0].text.slice(-Math.floor(MOST_BYTES / 6)) }];
  const at = Math.max(0, ...times.map(time).filter(Number.isFinite));
  return [{
    program, source: source.slice(0, LONGEST_NAME), title: [...(string(title).trim() || first).replace(/\s+/g, " ").trim()].slice(0, LONGEST_TITLE).join(""),
    at: Math.floor(Math.min(at, Date.now())), folder: (string(folder).split(/[\\/]/).filter(Boolean).at(-1) ?? "").slice(0, LONGEST_NAME), turns, cut: turns.length < all || size > MOST_BYTES
  }];
}

function claudeCode(rows) {
  const own = rows.filter(row => (row.type === "user" || row.type === "assistant") && isObject(row.message) && !row.isSidechain && !row.isMeta && !row.isCompactSummary);
  const name = rows.findLast(row => row.type === "custom-title")?.customTitle ?? rows.findLast(row => row.type === "ai-title")?.aiTitle ?? rows.findLast(row => row.type === "summary")?.summary;
  return chat("claude-code", { source: own[0]?.sessionId, title: name, folder: own[0]?.cwd, times: [own.at(-1)?.timestamp] },
    own.map(({ type, message }) => ({ who: type === "user" ? "you" : "ai", text: said(message.content) })));
}

function codex(rows) {
  const parts = rows.map(row => isObject(row.payload) ? { ...row.payload, group: row.type } : row);
  const head = parts.find(part => part.group === "session_meta") ?? parts[0];
  // What the program showed. Older files have only what went to the AI.
  const shown = parts.filter(part => part.group === "event_msg" && (part.type === "user_message" || part.type === "agent_message"));
  const turns = shown.some(part => part.type === "user_message")
    ? shown.map(part => ({ who: part.type === "user_message" ? "you" : "ai", text: string(part.message) }))
    : parts.filter(part => part.type === "message" && ["user", "assistant"].includes(part.role)).map(part => ({ who: part.role === "user" ? "you" : "ai", text: said(part.content) }));
  return chat("codex", { source: head.id, folder: head.cwd, times: [rows.at(-1).timestamp, head.timestamp] }, turns);
}

function pi(rows) {
  const entries = rows.slice(1).filter(row => string(row.id)), byId = new Map(entries.map(row => [row.id, row]));
  const way = branch(byId, entries.at(-1)?.id, row => row.parentId).filter(row => row.type === "message" && isObject(row.message));
  return chat("pi", { source: rows[0].id, title: entries.findLast(row => row.type === "session_info")?.name, folder: rows[0].cwd, times: [way.at(-1)?.timestamp, rows[0].timestamp] },
    way.filter(({ message }) => ["user", "assistant"].includes(message.role)).map(({ message }) => ({ who: message.role === "user" ? "you" : "ai", text: said(message.content) })));
}

function chatGpt(one) {
  const way = branch(new Map(Object.entries(one.mapping).filter(([, node]) => isObject(node))), one.current_node, node => node.parent).map(node => node.message).filter(isObject);
  const heard = way.filter(({ author, weight, recipient, metadata }) => ["user", "assistant"].includes(author?.role) && weight !== 0 && (recipient ?? "all") === "all" && !metadata?.is_visually_hidden_from_conversation);
  return chat("chatgpt", { source: one.conversation_id ?? one.id, title: one.title, times: [one.update_time, one.create_time] },
    heard.filter(({ content }) => ["text", "multimodal_text"].includes(content?.content_type) && Array.isArray(content.parts))
      .map(({ author, content }) => ({ who: author.role === "user" ? "you" : "ai", text: content.parts.filter(part => typeof part === "string").join("\n\n") })));
}

const claudeWeb = one => chat("claude", { source: one.uuid, title: one.name, times: [one.updated_at, one.created_at] },
  list(one.chat_messages).map(message => ({ who: message.sender === "human" ? "you" : "ai", text: said(message.content) || string(message.text) })));

function whole(text) { try { return JSON.parse(text); } catch { return null; } }

/** All chats in the text of one file. None when AMC does not know the file, or when nobody said anything in it. */
export function readOldChats(text) {
  if (/^\s*\[/.test(text)) {
    return list(whole(text)).flatMap(one => isObject(one.mapping) ? chatGpt(one) : Array.isArray(one.chat_messages) ? claudeWeb(one) : []);
  }
  const rows = text.split("\n").map(line => line.trimStart().startsWith("{") ? whole(line) : null).filter(isObject);
  if (rows.length === 0) return [];
  if (rows[0].type === "session") return rows[0].version === 3 ? pi(rows) : [];
  if (rows.some(row => string(row.sessionId) && isObject(row.message))) return claudeCode(rows);
  return rows.some(row => row.type === "session_meta" || row.type === "response_item") || (string(rows[0].id) && "instructions" in rows[0]) ? codex(rows) : [];
}

/** The end of an old chat as the first words of a new one. An AI takes only so much in one question. */
export function carryOver({ program, title, turns }, most = 12_000) {
  const name = PROGRAMS[program] ?? "another program", start = `This is an earlier chat with ${name}, called "${title}". Go on from here.\n\n`;
  const parts = [], bytes = value => new TextEncoder().encode(value).length;
  let left = most - bytes(start) - 20, all = true;
  for (const { who, text } of [...turns].reverse()) {
    const head = who === "you" ? "Me: " : `${name}: `, room = left - bytes(head) - 2;
    if (bytes(text) <= room) { parts.unshift(head + text); left = room - bytes(text); continue; }
    all = false;
    if (parts.length === 0) parts.unshift(`${head}${new TextDecoder().decode(new TextEncoder().encode(text).slice(-room)).replace(/^\uFFFD+/, "")}`);
    break;
  }
  return { words: `${all ? start : start.replace("Go on from here.", "Only its end is here. Go on from there.")}${parts.join("\n\n")}\n\n`, all };
}
