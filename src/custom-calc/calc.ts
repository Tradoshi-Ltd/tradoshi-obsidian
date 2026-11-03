import { evaluate, type Field, type Formula } from "./formula";

// What a custom calculation card adds up: a formula over the trades the trader chose
// (all, some symbols, a tag, or a property he added to his notes), totalled by year or
// by month. Pure: no Obsidian, so it can be tested.

export type CalcScope = "all" | "symbols" | "tag" | "property";
export type CalcPeriod = "year" | "month";

export interface CalcConfig {
	name: string;
	scope: CalcScope;
	/** Symbols separated by commas; * stands for any characters ("*.US"). */
	symbols: string;
	tag: string;
	/** A property of the trade notes, and the value the trades must have. */
	property: string;
	value: string;
	formula: string;
	/** `contract_size` in the formula; 1 when not given. */
	contractSize: number | null;
	period: CalcPeriod;
	/** An amount in the currency of the dashboard (its trades only), or a plain number (all trades). */
	money: boolean;
}

export const EMPTY_CALC: CalcConfig = { name: "", scope: "all", symbols: "", tag: "", property: "", value: "", formula: "", contractSize: null, period: "year", money: true };

/** The figures of a trade a calculation reads. */
export interface CalcTrade {
	day: string;
	symbol: string;
	tags: string[];
	currency: string;
	pnl: number;
	r: number | null;
	entry: number | null;
	exit: number | null;
	volume: number | null;
	commission: number;
	swap: number;
}

export interface PeriodTotal {
	/** "2026" for a year, "2026-11" for a month. */
	key: string;
	total: number;
	trades: number;
}

export interface CalcResult {
	/** The period that holds today, even without a trade. */
	current: PeriodTotal;
	/** Every period with a trade counted, the latest first. */
	periods: PeriodTotal[];
	/** Trades the choice of trades keeps. */
	matched: number;
	counted: number;
	/** Trades left out because a field of the formula is empty, by field. */
	missing: Partial<Record<Field, number>>;
	missingTrades: number;
	/** Trades left out because the formula divides by zero for them. */
	invalid: number;
	/** Trades left out of an amount because they are in another currency. */
	otherCurrency: number;
}

export function periodKey(day: string, period: CalcPeriod): string {
	return period === "year" ? day.slice(0, 4) : day.slice(0, 7);
}

/** The patterns of a list of symbols: "AAPL, *.US" keeps AAPL and every symbol ending in .US. */
export function symbolPatterns(list: string): RegExp[] {
	return list
		.split(/[,;\s]+/)
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => new RegExp(`^${s.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i"));
}

const norm = (v: string): string => v.trim().replace(/^#/, "").toLowerCase();

/** A property value against the wanted one: any value when none is wanted, any item of a list. */
export function propertyMatches(v: unknown, wanted: string): boolean {
	if (v === null || v === undefined) return false;
	if (Array.isArray(v)) return v.some((x) => propertyMatches(x, wanted));
	if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") return false;
	const s = String(v).trim();
	if (!wanted.trim()) return s !== "";
	return s.toLowerCase() === wanted.trim().toLowerCase();
}

/**
 * Whether a trade is one the card adds up. `prop` reads a property of the trade note
 * (undefined for a trade without a note, as in the sample journal).
 */
export function inScope<T extends CalcTrade>(config: CalcConfig, t: T, prop: (t: T, name: string) => unknown, patterns: RegExp[] = symbolPatterns(config.symbols)): boolean {
	switch (config.scope) {
		case "all":
			return true;
		case "symbols":
			return patterns.some((p) => p.test(t.symbol));
		case "tag":
			return !!norm(config.tag) && t.tags.some((x) => norm(x) === norm(config.tag));
		case "property":
			return !!config.property.trim() && propertyMatches(prop(t, config.property.trim()), config.value);
	}
}

/** The values of the fields for one trade. Costs not written are none; prices and R may be unknown. */
export function fieldValues(t: CalcTrade, contractSize: number | null): Record<Field, number | null> {
	return {
		entry: t.entry,
		exit: t.exit,
		volume: t.volume,
		pnl: t.pnl,
		commission: t.commission,
		swap: t.swap,
		r_multiple: t.r,
		contract_size: contractSize ?? 1,
	};
}

export function computeCalc<T extends CalcTrade>(config: CalcConfig, formula: Formula, trades: T[], today: string, currency: string, prop: (t: T, name: string) => unknown): CalcResult {
	const patterns = symbolPatterns(config.symbols);
	const totals = new Map<string, PeriodTotal>();
	const missing: Partial<Record<Field, number>> = {};
	let matched = 0;
	let counted = 0;
	let missingTrades = 0;
	let invalid = 0;
	let otherCurrency = 0;
	for (const t of trades) {
		if (!inScope(config, t, prop, patterns)) continue;
		matched++;
		if (config.money && t.currency !== currency) {
			otherCurrency++;
			continue;
		}
		const values = fieldValues(t, config.contractSize);
		const v = evaluate(formula.node, values);
		if (v === null) {
			missingTrades++;
			for (const f of formula.fields) if (values[f] === null) missing[f] = (missing[f] ?? 0) + 1;
			continue;
		}
		if (!Number.isFinite(v)) {
			invalid++;
			continue;
		}
		counted++;
		const key = periodKey(t.day, config.period);
		const p = totals.get(key) ?? { key, total: 0, trades: 0 };
		p.total += v;
		p.trades++;
		totals.set(key, p);
	}
	const periods = [...totals.values()].sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
	const now = periodKey(today, config.period);
	return { current: totals.get(now) ?? { key: now, total: 0, trades: 0 }, periods, matched, counted, missing, missingTrades, invalid, otherCurrency };
}
