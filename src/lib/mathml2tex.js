// Best-effort MathML -> TeX, used for Markdown output when a page renders
// math without keeping its TeX source (e.g. MathJax 3). KaTeX pages keep the
// source in <annotation encoding="application/x-tex">, which wins when present.

const GREEK = {
  α: "\\alpha", β: "\\beta", γ: "\\gamma", δ: "\\delta", ϵ: "\\epsilon", ε: "\\varepsilon", ζ: "\\zeta", η: "\\eta",
  θ: "\\theta", ϑ: "\\vartheta", ι: "\\iota", κ: "\\kappa", λ: "\\lambda", μ: "\\mu", ν: "\\nu", ξ: "\\xi", π: "\\pi",
  ϖ: "\\varpi", ρ: "\\rho", ϱ: "\\varrho", σ: "\\sigma", ς: "\\varsigma", τ: "\\tau", υ: "\\upsilon", ϕ: "\\phi",
  φ: "\\varphi", χ: "\\chi", ψ: "\\psi", ω: "\\omega", Γ: "\\Gamma", Δ: "\\Delta", Θ: "\\Theta", Λ: "\\Lambda",
  Ξ: "\\Xi", Π: "\\Pi", Σ: "\\Sigma", Υ: "\\Upsilon", Φ: "\\Phi", Ψ: "\\Psi", Ω: "\\Omega",
};
const SYMBOLS = {
  "−": "-", "×": "\\times", "⋅": "\\cdot", "·": "\\cdot", "÷": "\\div", "≤": "\\le", "≥": "\\ge", "≠": "\\neq",
  "≈": "\\approx", "≡": "\\equiv", "∼": "\\sim", "≃": "\\simeq", "∝": "\\propto", "±": "\\pm", "∓": "\\mp",
  "→": "\\to", "←": "\\leftarrow", "↔": "\\leftrightarrow", "⇒": "\\Rightarrow", "⇐": "\\Leftarrow", "⇔": "\\Leftrightarrow",
  "↦": "\\mapsto", "∑": "\\sum", "∏": "\\prod", "∫": "\\int", "∮": "\\oint", "∞": "\\infty", "∈": "\\in", "∉": "\\notin",
  "⊂": "\\subset", "⊆": "\\subseteq", "⊃": "\\supset", "⊇": "\\supseteq", "∪": "\\cup", "∩": "\\cap", "∅": "\\emptyset",
  "∂": "\\partial", "∇": "\\nabla", "…": "\\ldots", "⋯": "\\cdots", "⋮": "\\vdots", "⋱": "\\ddots", "∀": "\\forall",
  "∃": "\\exists", "¬": "\\neg", "∧": "\\land", "∨": "\\lor", "⊤": "\\top", "⊥": "\\perp", "∘": "\\circ", "⊙": "\\odot",
  "⊗": "\\otimes", "⊕": "\\oplus", "∥": "\\parallel", "‖": "\\|", "⟨": "\\langle", "⟩": "\\rangle", "⌊": "\\lfloor",
  "⌋": "\\rfloor", "⌈": "\\lceil", "⌉": "\\rceil", "{": "\\{", "}": "\\}", "∣": "\\mid", "′": "'", "″": "''",
  "ℓ": "\\ell", "ℏ": "\\hbar", "⁡": "", "⁢": "", "⁣": ",", "⁤": "+", " ": " ", "%": "\\%", "#": "\\#", "&": "\\&",
  "_": "\\_", "$": "\\$",
};
const DOUBLE_STRUCK = { ℝ: "R", ℕ: "N", ℤ: "Z", ℚ: "Q", ℂ: "C", ℙ: "P", "𝔼": "E" };
const ACCENTS = { "^": "\\hat", "ˆ": "\\hat", "¯": "\\bar", "‾": "\\overline", "~": "\\tilde", "˜": "\\tilde", "→": "\\vec", "⃗": "\\vec", "˙": "\\dot", "¨": "\\ddot", "⏞": "\\overbrace", "⏟": "\\underbrace", "_": "\\underline" };
const BIG_OPS = /^\\(sum|prod|int|oint|lim|max|min|sup|inf|bigcup|bigcap|argmax|argmin)/;
const VARIANT = { bold: "\\mathbf", "double-struck": "\\mathbb", script: "\\mathcal", calligraphic: "\\mathcal", fraktur: "\\mathfrak", "sans-serif": "\\mathsf", monospace: "\\mathtt", normal: "\\mathrm" };

const kids = (el) => [...el.children];
const g = (s) => (/^(\\[a-zA-Z]+|.)$/u.test(s) ? s : `{${s}}`);

function mapChars(text) {
  let out = "";
  for (const ch of text) {
    if (GREEK[ch]) out += GREEK[ch] + " ";
    else if (SYMBOLS[ch] !== undefined) out += SYMBOLS[ch] + (/^\\[a-zA-Z]+$/.test(SYMBOLS[ch]) ? " " : "");
    else if (DOUBLE_STRUCK[ch]) out += `\\mathbb{${DOUBLE_STRUCK[ch]}}`;
    else out += ch;
  }
  return out.replace(/ +$/, "");
}

function convert(el) {
  const name = el.localName;
  const t = () => el.textContent.trim();
  const ch = kids(el);
  const all = () => ch.map(convert).join(" ").replace(/\s+/g, " ").trim();
  switch (name) {
    case "math": case "mrow": case "mstyle": case "mpadded": case "merror": case "mprescripts": {
      return all();
    }
    case "semantics": {
      const tex = el.querySelector('annotation[encoding="application/x-tex"]');
      return tex ? tex.textContent.trim() : ch[0] ? convert(ch[0]) : "";
    }
    case "annotation": case "annotation-xml": case "mphantom": case "none": return "";
    case "mi": {
      const s = t();
      const variant = el.getAttribute("mathvariant");
      if (s.length > 1 && !GREEK[s] && !DOUBLE_STRUCK[s]) {
        if (/^(sin|cos|tan|log|ln|exp|max|min|lim|sup|inf|det|arg|softmax)$/.test(s) && s !== "softmax") return `\\${s}`;
        return `\\mathrm{${s}}`;
      }
      const base = mapChars(s);
      if (variant && VARIANT[variant] && variant !== "italic" && !base.startsWith("\\")) return `${VARIANT[variant]}{${base}}`;
      return base;
    }
    case "mn": return t();
    case "mo": {
      const s = t();
      if (/^[a-z]{2,}$/i.test(s)) return `\\operatorname{${s}}`;
      return mapChars(s);
    }
    case "mtext": {
      const s = el.textContent;
      return s.trim() ? `\\text{${s.replace(/[{}\\]/g, "")}}` : " ";
    }
    case "ms": return `\\text{"${t()}"}`;
    case "mspace": return "\\,";
    case "msub": return `${g(convert(ch[0]))}_${g(convert(ch[1]))}`;
    case "msup": return `${g(convert(ch[0]))}^${g(convert(ch[1]))}`;
    case "msubsup": return `${g(convert(ch[0]))}_${g(convert(ch[1]))}^${g(convert(ch[2]))}`;
    case "mfrac": {
      const thin = el.getAttribute("linethickness");
      if (thin === "0" || thin === "0px") return `\\binom{${convert(ch[0])}}{${convert(ch[1])}}`;
      return `\\frac{${convert(ch[0])}}{${convert(ch[1])}}`;
    }
    case "msqrt": return `\\sqrt{${all()}}`;
    case "mroot": return `\\sqrt[${convert(ch[1])}]{${convert(ch[0])}}`;
    case "mover": {
      const base = convert(ch[0]);
      const over = ch[1]?.textContent.trim();
      if (ACCENTS[over]) return `${ACCENTS[over]}{${base}}`;
      if (BIG_OPS.test(base)) return `${base}^${g(convert(ch[1]))}`;
      return `\\overset{${convert(ch[1])}}{${base}}`;
    }
    case "munder": {
      const base = convert(ch[0]);
      const under = ch[1]?.textContent.trim();
      if (under === "_" || under === "‾" || under === "¯") return `\\underline{${base}}`;
      if (under === "⏟") return `\\underbrace{${base}}`;
      if (BIG_OPS.test(base) || /^\\operatorname|^\\(max|min|lim)/.test(base)) return `${base}_${g(convert(ch[1]))}`;
      return `\\underset{${convert(ch[1])}}{${base}}`;
    }
    case "munderover": return `${g(convert(ch[0]))}_${g(convert(ch[1]))}^${g(convert(ch[2]))}`;
    case "mmultiscripts": return all();
    case "mtable": {
      const rows = ch.map((tr) => kids(tr).map((td) => convert(td)).join(" & "));
      return `\\begin{matrix} ${rows.join(" \\\\ ")} \\end{matrix}`;
    }
    case "mtr": case "mlabeledtr": return ch.map(convert).join(" & ");
    case "mtd": return all();
    case "menclose": return `\\boxed{${all()}}`;
    case "mfenced": {
      const open = el.getAttribute("open") ?? "(";
      const close = el.getAttribute("close") ?? ")";
      return `\\left${mapChars(open) || "."} ${ch.map(convert).join(", ")} \\right${mapChars(close) || "."}`;
    }
    default: return all() || mapChars(t());
  }
}

export function mathmlToTex(mathEl) {
  const ann = mathEl.querySelector('annotation[encoding="application/x-tex"]');
  if (ann) return ann.textContent.trim();
  return convert(mathEl).replace(/\s+/g, " ").replace(/\s*([_^])\s*/g, "$1").trim();
}
