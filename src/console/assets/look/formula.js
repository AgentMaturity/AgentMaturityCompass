// A formula in an answer, drawn with the MathML that every browser has. AIs write formulas in the way of LaTeX: \frac{a}{b}.
// This reads the part of it that stands in answers. A formula with something else in it stays as it is written, because half
// a formula says something wrong. The text is from a stranger: every sign goes through html`…`, and nothing here loads or runs.
import { html } from "./html.js";

const LONGEST = 4000, IN_A_LINE = 1000, DEEPEST = 30;
class NotRead extends Error {}

const letters = (text) => Object.assign(Object.create(null), Object.fromEntries(text.trim().split(/\s+/).map((pair) => pair.split(":")))); // \constructor is no name
const NAMES = letters(`alpha:α beta:β gamma:γ delta:δ epsilon:ϵ varepsilon:ε zeta:ζ eta:η theta:θ vartheta:ϑ iota:ι kappa:κ lambda:λ mu:μ nu:ν
  xi:ξ omicron:ο pi:π varpi:ϖ rho:ρ varrho:ϱ sigma:σ varsigma:ς tau:τ upsilon:υ phi:ϕ varphi:φ chi:χ psi:ψ omega:ω Gamma:Γ Delta:Δ Theta:Θ Lambda:Λ
  Xi:Ξ Pi:Π Sigma:Σ Upsilon:Υ Phi:Φ Psi:Ψ Omega:Ω infty:∞ partial:∂ nabla:∇ hbar:ℏ ell:ℓ Re:ℜ Im:ℑ aleph:ℵ emptyset:∅ varnothing:∅ imath:ı jmath:ȷ
  angle:∠ triangle:△ square:□ blacksquare:■ checkmark:✓ degree:° top:⊤ bot:⊥ ldots:… dots:… cdots:⋯ vdots:⋮ ddots:⋱ dotsc:… dotsb:⋯`);
const SIGNS = letters(`times:× cdot:⋅ div:÷ pm:± mp:∓ ast:∗ star:⋆ circ:∘ bullet:∙ oplus:⊕ ominus:⊖ otimes:⊗ odot:⊙ wedge:∧ land:∧ vee:∨ lor:∨ cap:∩ cup:∪
  setminus:∖ leq:≤ le:≤ geq:≥ ge:≥ neq:≠ ne:≠ ll:≪ gg:≫ approx:≈ equiv:≡ sim:∼ simeq:≃ cong:≅ propto:∝ in:∈ notin:∉ ni:∋ subset:⊂ supset:⊃ subseteq:⊆
  supseteq:⊇ subsetneq:⊊ to:→ rightarrow:→ leftarrow:← leftrightarrow:↔ longrightarrow:⟶ longleftarrow:⟵ Rightarrow:⇒ Leftarrow:⇐ Leftrightarrow:⇔ Longrightarrow:⟹
  implies:⟹ iff:⟺ mapsto:↦ uparrow:↑ downarrow:↓ rightharpoonup:⇀ rightleftharpoons:⇌ forall:∀ exists:∃ nexists:∄ neg:¬ lnot:¬ mid:∣ nmid:∤ parallel:∥ perp:⊥
  vdash:⊢ models:⊨ therefore:∴ because:∵ colon:: prime:′ lt:< gt:> doteq:≐ triangleq:≜ asymp:≍ prec:≺ succ:≻ preceq:⪯ succeq:⪰ hookrightarrow:↪ backslash:\\`);
const FENCES = letters("lbrace:{ rbrace:} langle:⟨ rangle:⟩ lfloor:⌊ rfloor:⌋ lceil:⌈ rceil:⌉ vert:| lvert:| rvert:| Vert:‖ lVert:‖ rVert:‖ lbrack:[ rbrack:]");
const BIG = letters("sum:∑ prod:∏ coprod:∐ bigcup:⋃ bigcap:⋂ bigoplus:⨁ bigotimes:⨂ bigvee:⋁ bigwedge:⋀");
const INTEGRALS = letters("int:∫ iint:∬ iiint:∭ oint:∮");
const LIMITS = new Set("lim max min sup inf limsup liminf argmax argmin det gcd Pr".split(" "));
const FUNCTIONS = new Set("sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log ln lg exp dim ker deg hom arg".split(" "));
const OVER = { hat: "^", widehat: "^", bar: "‾", overline: "‾", vec: "→", overrightarrow: "→", dot: "˙", ddot: "¨", tilde: "~", widetilde: "~", check: "ˇ", overbrace: "⏞" };
const UNDER = { underline: "_", underbrace: "⏟" };
const WIDE = new Set(["widehat", "overline", "overrightarrow", "widetilde", "overbrace", "underline", "underbrace"]);
const SPACES = { ",": "0.17em", ":": "0.22em", ">": "0.22em", ";": "0.28em", "!": "-0.17em", " ": "0.33em", "~": "0.33em", quad: "1em", qquad: "2em", thinspace: "0.17em", enspace: "0.5em" };
const SILENT = new Set("displaystyle textstyle scriptstyle limits nolimits nonumber notag hline strut mathstrut".split(" "));
const SIZES = /^(?:big|Big|bigg|Bigg)[lrm]?$/;
const TEXTS = new Set("text textrm textnormal textbf textit textsf texttt mbox".split(" "));
const ALPHABETS = { mathbf: "bold", boldsymbol: "bold", bm: "bold", mathbb: "double", mathcal: "script", mathscr: "script", mathfrak: "gothic", mathrm: "", mathit: "", mathsf: "", mathtt: "", mathnormal: "", operatorname: "" };
// Unicode has a place of its own for these letters: [the first capital, the first small letter, the first digit].
const PLACES = { bold: [0x1d400, 0x1d41a, 0x1d7ce], double: [0x1d538, 0x1d552, 0x1d7d8], script: [0x1d49c, 0x1d4b6], gothic: [0x1d504, 0x1d51e] };
const ELSEWHERE = { double: letters("C:ℂ H:ℍ N:ℕ P:ℙ Q:ℚ R:ℝ Z:ℤ"), script: letters("B:ℬ E:ℰ F:ℱ H:ℋ I:ℐ L:ℒ M:ℳ R:ℛ e:ℯ g:ℊ o:ℴ"), gothic: letters("C:ℭ H:ℌ I:ℑ R:ℜ Z:ℨ") };
const TABLES = { matrix: ["", ""], smallmatrix: ["", ""], pmatrix: ["(", ")"], bmatrix: ["[", "]"], Bmatrix: ["{", "}"], vmatrix: ["|", "|"], Vmatrix: ["‖", "‖"], cases: ["{", ""], array: ["", ""] };
const LINES = new Set("aligned align align* split gather gather* gathered equation equation* eqnarray multline".split(" "));

function inAlphabet(letter, kind) {
  const known = ELSEWHERE[kind]?.[letter], [capital, small, digit] = PLACES[kind] ?? [];
  if (known || !kind) return known ?? letter;
  const code = letter.codePointAt(0), from = (first, start) => (start ? String.fromCodePoint(start + code - first) : letter);
  if (/[A-Z]/.test(letter)) return from(65, capital);
  return /[a-z]/.test(letter) ? from(97, small) : /\d/.test(letter) ? from(48, digit) : letter;
}

const row = (parts) => (parts.length === 1 ? parts[0] : html`<mrow>${parts}</mrow>`);
const sign = (text, stretchy) => html`<mo${stretchy !== undefined && html` stretchy="${stretchy}"`}>${text}</mo>`;
const space = (width) => html`<mspace width="${width}"></mspace>`;

class Formula {
  at = 0;
  depth = 0;

  constructor(text) {
    this.tokens = text.match(/\\[a-zA-Z]+|\\[^]|\s+|\d+(?:\.\d+)?|[^]/gu) ?? [];
  }

  peek() {
    while (/^\s/.test(this.tokens[this.at] ?? "")) this.at += 1;
    return this.tokens[this.at];
  }
  next() {
    const token = this.peek();
    this.at += 1;
    return token;
  }
  need(token) { if (this.next() !== token) throw new NotRead(); }

  /** Everything up to one of these signs, which stays. */
  until(...ends) {
    if ((this.depth += 1) > DEEPEST) throw new NotRead();
    const parts = [];
    for (let token = this.peek(); !ends.includes(token); token = this.peek()) {
      if (token === undefined || ["}", "&", "\\\\", "\\end", "\\right"].includes(token)) throw new NotRead();
      const part = this.scripted();
      if (part) parts.push(part);
    }
    this.depth -= 1;
    return row(parts);
  }
  group() {
    if (this.peek() === "{") {
      this.next();
      const inside = this.until("}");
      this.next();
      return inside;
    }
    if ((this.depth += 1) > DEEPEST) throw new NotRead();
    const drawn = this.atom()?.drawn ?? row([]);
    this.depth -= 1;
    return drawn;
  }
  /** The letters of a group as they stand, for words and names. */
  plain() {
    if (this.next() !== "{") throw new NotRead();
    let text = "", open = 1;
    for (; open > 0; this.at += 1) {
      const token = this.tokens[this.at];
      if (token === undefined) throw new NotRead();
      open += token === "{" ? 1 : token === "}" ? -1 : 0;
      if (open > 0 && !["{", "}"].includes(token)) text += /^\\[^a-zA-Z]$/.test(token) ? token.slice(1) : token;
    }
    if (text.includes("\\") || text.includes("$")) throw new NotRead();
    return text;
  }

  /** One part with what stands above and below it. */
  scripted() {
    const base = this.atom();
    let above, below, primes = "";
    for (let token = this.peek(); ["^", "_", "'", "\\limits", "\\nolimits"].includes(token); token = this.peek()) {
      this.next();
      if (token === "'") primes += "′";
      else if (token === "^" && !above) above = this.group();
      else if (token === "_" && !below) below = this.group();
      else if (!token.startsWith("\\")) throw new NotRead();
    }
    if (primes) above = above ? row([sign(primes), above]) : sign(primes);
    const drawn = base?.drawn ?? row([]);
    if (!above && !below) return base?.drawn;
    if (base?.limits) return above && below ? html`<munderover>${drawn}${below}${above}</munderover>` : above ? html`<mover>${drawn}${above}</mover>` : html`<munder>${drawn}${below}</munder>`;
    return above && below ? html`<msubsup>${drawn}${below}${above}</msubsup>` : above ? html`<msup>${drawn}${above}</msup>` : html`<msub>${drawn}${below}</msub>`;
  }

  /** @returns {{ drawn: object, limits?: boolean } | undefined} */
  atom() {
    const token = this.next();
    if (token === undefined || ["}", "&", "^", "_", "$", "#", "%"].includes(token)) throw new NotRead();
    if (token === "{") {
      this.at -= 1;
      return { drawn: this.group() };
    }
    if (token[0] === "\\" && token.length > 1) return this.command(token.slice(1));
    if (/^\d/.test(token)) return { drawn: html`<mn>${token}</mn>` };
    if (/^\p{L}/u.test(token)) return { drawn: html`<mi>${token}</mi>` };
    if (token === "~") return { drawn: space(SPACES["~"]) };
    return { drawn: sign(token === "-" ? "−" : token === "*" ? "∗" : token, "()[]|/".includes(token) ? "false" : undefined) };
  }

  fence() {
    const token = this.next() ?? "", name = token.slice(1);
    if (token === ".") return "";
    if (token[0] === "\\") return name === "|" ? "‖" : ["{", "}"].includes(name) ? name : FENCES[name] ?? this.lost();
    return "()[]|/<>".includes(token) && token ? token : this.lost();
  }
  /** @returns {never} */
  lost() { throw new NotRead(); }

  command(name) {
    if (name in Object.prototype) this.lost();
    if (NAMES[name]) return { drawn: html`<mi>${NAMES[name]}</mi>` };
    if (SIGNS[name]) return { drawn: sign(SIGNS[name]) };
    if (BIG[name]) return { drawn: sign(BIG[name]), limits: true };
    if (INTEGRALS[name]) return { drawn: sign(INTEGRALS[name]) };
    if (FENCES[name]) return { drawn: sign(FENCES[name], "false") };
    if (LIMITS.has(name)) return { drawn: html`<mo lspace="0.17em" rspace="0.17em" stretchy="false">${name.replace(/^(lim|arg)(?=.)/, "$1 ")}</mo>`, limits: true };
    if (FUNCTIONS.has(name)) return { drawn: html`<mo lspace="0.17em" rspace="0.17em" stretchy="false">${name}</mo>` };
    if (SPACES[name]) return { drawn: space(SPACES[name]) };
    if ("{}%$#&_".includes(name)) return { drawn: sign(name, "false") };
    if (name === "|") return { drawn: sign("‖", "false") };
    if (SILENT.has(name)) return undefined;
    if (SIZES.test(name)) return { drawn: sign(this.fence(), "false") };
    if (/^[dtc]?frac$/.test(name)) return { drawn: html`<mfrac>${this.group()}${this.group()}</mfrac>` };
    if (/^[dt]?binom$/.test(name)) return { drawn: row([sign("("), html`<mfrac linethickness="0">${this.group()}${this.group()}</mfrac>`, sign(")")]) };
    if (TEXTS.has(name)) return { drawn: html`<mtext>${this.plain().replace(/^\s|\s$/g, "\u00a0")}</mtext>` };
    if (name in ALPHABETS) return this.letters(name);
    if (OVER[name]) return { drawn: html`<mover accent="true">${this.group()}${sign(OVER[name], String(WIDE.has(name)))}</mover>`, limits: name === "overbrace" };
    if (UNDER[name]) return { drawn: html`<munder>${this.group()}${sign(UNDER[name], "true")}</munder>`, limits: true };
    return this.shaped(name);
  }

  letters(name) {
    const kind = ALPHABETS[name], greek = this.tokens.slice(this.at, this.at + 3).find((token) => /^\\[a-zA-Z]/.test(token));
    if (greek) return { drawn: this.group() }; // a Greek letter has no place in these alphabets
    const text = this.peek() === "{" ? this.plain() : this.next() ?? this.lost();
    const drawn = [...text].map((letter) => inAlphabet(letter, kind)).join("");
    if (name === "operatorname") return { drawn: html`<mo lspace="0.17em" rspace="0.17em" stretchy="false">${drawn}</mo>` };
    return { drawn: html`<mi mathvariant="normal">${drawn}</mi>` };
  }

  shaped(name) {
    if (name === "sqrt") {
      if (this.peek() !== "[") return { drawn: html`<msqrt>${this.group()}</msqrt>` };
      this.next();
      const degree = this.until("]");
      this.next();
      return { drawn: html`<mroot>${this.group()}${degree}</mroot>` };
    }
    if (name === "left") {
      const from = this.fence(), parts = [];
      if ((this.depth += 1) > DEEPEST) throw new NotRead();
      while (this.peek() !== "\\right") {
        if (this.peek() === "\\middle") { this.next(); parts.push(sign(this.fence(), "true")); } else {
          if (this.peek() === undefined) throw new NotRead();
          const part = this.scripted();
          if (part) parts.push(part);
        }
      }
      this.next();
      this.depth -= 1;
      const to = this.fence();
      return { drawn: html`<mrow>${from && sign(from, "true")}${parts}${to && sign(to, "true")}</mrow>` };
    }
    if (name === "boxed") return { drawn: html`<mrow class="w-boxed">${this.group()}</mrow>` };
    if (name === "overset" || name === "stackrel") { const above = this.group(); return { drawn: html`<mover>${this.group()}${above}</mover>` }; }
    if (name === "underset") { const below = this.group(); return { drawn: html`<munder>${this.group()}${below}</munder>` }; }
    if (name === "xrightarrow") return { drawn: html`<mover>${sign("→", "true")}${this.group()}</mover>` };
    if (name === "bmod" || name === "mod") return { drawn: html`<mo lspace="0.3em" rspace="0.3em">mod</mo>` };
    if (name === "pmod") return { drawn: row([space("0.5em"), sign("(", "false"), html`<mo rspace="0.3em">mod</mo>`, this.group(), sign(")", "false")]) };
    if (name === "tag") return { drawn: row([space("2em"), html`<mtext>(${this.plain()})</mtext>`]) };
    if (name === "not") return { drawn: sign(`${{ "\\in": "∈", "=": "=", "\\subset": "⊂", "\\equiv": "≡" }[this.next()] ?? this.lost()}\u0338`) };
    return name === "begin" ? this.table() : this.lost();
  }

  table() {
    const name = this.plain(), [from, to] = (Object.hasOwn(TABLES, name) && TABLES[name]) || (LINES.has(name) ? ["", ""] : this.lost());
    if (name === "array") this.plain(); // on which side the columns stand
    if ((this.depth += 1) > DEEPEST) throw new NotRead();
    const rows = [[[]]];
    for (let token = this.peek(); token !== "\\end"; token = this.peek()) {
      if (token === undefined) throw new NotRead();
      if (token === "&") { this.next(); rows.at(-1).push([]); } else if (token === "\\\\") {
        this.next();
        if (this.tokens[this.at] === "[") { this.next(); this.until("]"); this.next(); } // room between two lines
        rows.push([[]]);
      } else {
        const part = this.scripted();
        if (part) rows.at(-1).at(-1).push(part);
      }
    }
    this.next();
    if (this.plain() !== name) throw new NotRead();
    this.depth -= 1;
    if (rows.length > 1 && rows.at(-1).every((cell) => cell.length === 0)) rows.pop();
    const lines = LINES.has(name), kind = lines ? "w-lines" : name === "cases" ? "w-cases" : "";
    return { drawn: html`<mrow>${from && sign(from, "true")}<mtable${kind && html` class="${kind}"`}${lines && html` displaystyle="true"`}>${
      rows.map((cells) => html`<mtr>${cells.map((cell) => html`<mtd>${row(cell)}</mtd>`)}</mtr>`)}</mtable>${to && sign(to, "true")}</mrow>` };
  }

  all() {
    const lines = [[]];
    while (this.peek() !== undefined) {
      if (this.peek() === "\\\\") { this.next(); lines.push([]); continue; }
      const part = this.scripted();
      if (part) lines.at(-1).push(part);
    }
    return lines.length === 1 ? row(lines[0]) : html`<mtable displaystyle="true">${lines.map((line) => html`<mtr><mtd>${row(line)}</mtd></mtr>`)}</mtable>`;
  }
}

/** A formula as a part of a page. `block`: it stands on lines of its own.
 *  @param {string} text
 *  @param {boolean} block */
export function formula(text, block) {
  try {
    if (text.length > LONGEST) throw new NotRead();
    const drawn = new Formula(text.trim()).all();
    return block ? html`<div class="w-formula" tabindex="0" role="region" aria-label="Formula"><math display="block">${drawn}</math></div>` : html`<math>${drawn}</math>`;
  } catch (error) {
    if (!(error instanceof NotRead)) throw error;
    return block ? html`<div class="w-formula"><code>${text.trim()}</code></div>` : html`<code>${text.trim()}</code>`;
  }
}

/** Where a formula inside a line ends, and what stands in it: { text, end }. Null when none begins here. One $ is mostly money, so it
 *  needs a sign that money does not have. */
export function formulaAt(line, from) {
  const two = line.startsWith("$$", from), open = line[from] === "\\" ? line.slice(from, from + 2) : two ? "$$" : "$";
  const close = { "\\(": "\\)", "\\[": "\\]" }[open] ?? open, start = from + open.length, end = line.slice(start, start + IN_A_LINE).indexOf(close);
  if (end <= 0) return null;
  const text = line.slice(start, start + end), after = start + end + close.length;
  if (open === "$" && (/^\s|\s$|\n|`/.test(text) || /\d/.test(line[after] ?? "") || !(/^[A-Za-z]$|\\[a-zA-Z]|[\^_]/.test(text) || /^[^\d\s][^$]*[=<>+]/.test(text)))) return null;
  return text.trim() ? { text, end: after, block: open === "\\[" || two } : null;
}
