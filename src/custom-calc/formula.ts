// The formula of a custom calculation card: numbers, the fields of a trade, + - * / and
// parentheses. Read by a small parser of its own (text, then tokens, then a tree), never
// run as code: any other character or name is refused with the reason. Pure: no
// Obsidian, so it can be tested.

/** The fields a formula can use, as the trader writes them. */
export const FIELDS = ["entry", "exit", "volume", "pnl", "commission", "swap", "r_multiple", "contract_size"] as const;
export type Field = (typeof FIELDS)[number];

export type FormulaNode =
	| { k: "num"; v: number }
	| { k: "field"; f: Field }
	| { k: "neg"; e: FormulaNode }
	| { k: "bin"; op: "+" | "-" | "*" | "/"; l: FormulaNode; r: FormulaNode };

export interface Formula {
	node: FormulaNode;
	/** The fields the formula uses, in the order they first appear. */
	fields: Field[];
}

/**
 * Why a formula was refused. `at` is the position in the text, from 1; `text` the
 * character or word at fault.
 */
export type FormulaError =
	| { code: "empty" }
	| { code: "long"; max: number }
	| { code: "deep" }
	| { code: "char"; at: number; text: string }
	| { code: "comma"; at: number }
	| { code: "number"; at: number; text: string }
	| { code: "name"; at: number; text: string }
	| { code: "operand"; at: number; text: string }
	| { code: "operator"; at: number; text: string }
	| { code: "end" }
	| { code: "close" }
	| { code: "open"; at: number };

export const MAX_LENGTH = 500;
const MAX_DEPTH = 40;

type Op = "+" | "-" | "*" | "/" | "(" | ")";
type Token = { t: "num"; v: number; at: number; text: string } | { t: "field"; f: Field; at: number; text: string } | { t: "op"; op: Op; at: number; text: string };

// Signs a keyboard or a copy and paste may give, read as the usual operators.
const OPS: Record<string, Op> = { "+": "+", "-": "-", "\u2212": "-", "*": "*", "\u00d7": "*", "/": "/", "\u00f7": "/", "(": "(", ")": ")" };
const SPACE = /[ \t\r\n\u00a0\u202f]/;
const DIGIT = /[0-9.]/;
const WORD_START = /[A-Za-z_]/;
const WORD = /[A-Za-z0-9_]/;

class Refused extends Error {
	constructor(readonly error: FormulaError) {
		super(error.code);
	}
}

function tokenize(text: string): Token[] {
	const out: Token[] = [];
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (SPACE.test(c)) {
			i++;
			continue;
		}
		if (c === ",") throw new Refused({ code: "comma", at: i + 1 });
		if (DIGIT.test(c)) {
			let j = i;
			while (j < text.length && DIGIT.test(text[j])) j++;
			const raw = text.slice(i, j);
			if (!/^(\d+\.?\d*|\.\d+)$/.test(raw)) throw new Refused({ code: "number", at: i + 1, text: raw });
			out.push({ t: "num", v: Number(raw), at: i + 1, text: raw });
			i = j;
			continue;
		}
		if (WORD_START.test(c)) {
			let j = i;
			while (j < text.length && WORD.test(text[j])) j++;
			const raw = text.slice(i, j);
			const f = FIELDS.find((x) => x === raw.toLowerCase());
			if (!f) throw new Refused({ code: "name", at: i + 1, text: raw });
			out.push({ t: "field", f, at: i + 1, text: raw });
			i = j;
			continue;
		}
		const op = OPS[c];
		if (!op) throw new Refused({ code: "char", at: i + 1, text: c });
		out.push({ t: "op", op, at: i + 1, text: c });
		i++;
	}
	return out;
}

// expr   := term (("+" | "-") term)*
// term   := factor (("*" | "/") factor)*
// factor := ("+" | "-") factor | number | field | "(" expr ")"
class Parser {
	private i = 0;
	private depth = 0;

	constructor(private readonly tokens: Token[]) {}

	parse(): FormulaNode {
		const node = this.expr();
		const next = this.tokens[this.i];
		if (next) {
			if (next.t === "op" && next.op === ")") throw new Refused({ code: "open", at: next.at });
			throw new Refused({ code: "operator", at: next.at, text: next.text });
		}
		return node;
	}

	private peekOp(...ops: Op[]): Op | null {
		const tk = this.tokens[this.i];
		return tk && tk.t === "op" && ops.includes(tk.op) ? tk.op : null;
	}

	private enter(): void {
		if (++this.depth > MAX_DEPTH) throw new Refused({ code: "deep" });
	}

	private expr(): FormulaNode {
		let node = this.term();
		for (let op = this.peekOp("+", "-"); op; op = this.peekOp("+", "-")) {
			this.i++;
			node = { k: "bin", op: op as "+" | "-", l: node, r: this.term() };
		}
		return node;
	}

	private term(): FormulaNode {
		let node = this.factor();
		for (let op = this.peekOp("*", "/"); op; op = this.peekOp("*", "/")) {
			this.i++;
			node = { k: "bin", op: op as "*" | "/", l: node, r: this.factor() };
		}
		return node;
	}

	private factor(): FormulaNode {
		const tk = this.tokens[this.i];
		if (!tk) throw new Refused({ code: "end" });
		this.enter();
		try {
			if (tk.t === "num") {
				this.i++;
				return { k: "num", v: tk.v };
			}
			if (tk.t === "field") {
				this.i++;
				return { k: "field", f: tk.f };
			}
			if (tk.op === "+" || tk.op === "-") {
				this.i++;
				const e = this.factor();
				return tk.op === "-" ? { k: "neg", e } : e;
			}
			if (tk.op === "(") {
				this.i++;
				const inner = this.expr();
				if (!this.peekOp(")")) {
					const next = this.tokens[this.i];
					if (!next) throw new Refused({ code: "close" });
					throw new Refused({ code: "operator", at: next.at, text: next.text });
				}
				this.i++;
				return inner;
			}
			throw new Refused({ code: "operand", at: tk.at, text: tk.text });
		} finally {
			this.depth--;
		}
	}
}

function fieldsOf(node: FormulaNode, into: Field[] = []): Field[] {
	if (node.k === "field" && !into.includes(node.f)) into.push(node.f);
	else if (node.k === "neg") fieldsOf(node.e, into);
	else if (node.k === "bin") {
		fieldsOf(node.l, into);
		fieldsOf(node.r, into);
	}
	return into;
}

export function parseFormula(text: string): { ok: true; formula: Formula } | { ok: false; error: FormulaError } {
	if (!text.trim()) return { ok: false, error: { code: "empty" } };
	if (text.length > MAX_LENGTH) return { ok: false, error: { code: "long", max: MAX_LENGTH } };
	try {
		const node = new Parser(tokenize(text)).parse();
		return { ok: true, formula: { node, fields: fieldsOf(node) } };
	} catch (e) {
		if (e instanceof Refused) return { ok: false, error: e.error };
		throw e;
	}
}

/**
 * The value of a formula for one trade. Null when a field it uses has no value;
 * a division by zero gives a value that is not finite, for the caller to leave out.
 */
export function evaluate(node: FormulaNode, values: Partial<Record<Field, number | null>>): number | null {
	switch (node.k) {
		case "num":
			return node.v;
		case "field":
			return values[node.f] ?? null;
		case "neg": {
			const v = evaluate(node.e, values);
			return v === null ? null : -v;
		}
		case "bin": {
			const l = evaluate(node.l, values);
			const r = evaluate(node.r, values);
			if (l === null || r === null) return null;
			if (node.op === "+") return l + r;
			if (node.op === "-") return l - r;
			if (node.op === "*") return l * r;
			return l / r;
		}
	}
}
