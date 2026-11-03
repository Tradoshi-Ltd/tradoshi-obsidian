import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "tradoshi-calc-"));
async function load(entry, name) {
	const out = join(dir, name);
	writeFileSync(out, buildSync({ entryPoints: [entry], bundle: true, format: "esm", write: false }).outputFiles[0].text);
	return import(pathToFileURL(out).href);
}
const f = await load("src/custom-calc/formula.ts", "formula.mjs");
const c = await load("src/custom-calc/calc.ts", "calc.mjs");

const run = (text, values = {}) => {
	const p = f.parseFormula(text);
	assert.ok(p.ok, `${text}: ${JSON.stringify(p.error)}`);
	return f.evaluate(p.formula.node, values);
};
const refused = (text) => {
	const p = f.parseFormula(text);
	assert.equal(p.ok, false, `${text} should be refused`);
	return p.error;
};

test("formula: the tax of the example, on one trade", () => {
	assert.ok(Math.abs(run("0.003 * entry * volume", { entry: 150, volume: 10 }) - 4.5) < 1e-12);
});

test("formula: precedence, parentheses, signs, left to right", () => {
	assert.equal(run("2 + 3 * 4"), 14);
	assert.equal(run("(2 + 3) * 4"), 20);
	assert.equal(run("-2 * 3"), -6);
	assert.equal(run("2 - -3"), 5);
	assert.equal(run("1 - 2 - 3"), -4);
	assert.equal(run("8 / 2 / 2"), 2);
	assert.equal(run("10 / 4"), 2.5);
	assert.equal(run(".5 + 5."), 5.5);
	assert.equal(run("((((1))))"), 1);
	assert.equal(run("+pnl", { pnl: 7 }), 7);
});

test("formula: names without regard to case, and the signs of a keyboard", () => {
	assert.equal(run("Entry * VOLUME", { entry: 2, volume: 3 }), 6);
	assert.equal(run("6 \u00d7 2 \u00f7 4 \u2212 1"), 2);
	assert.equal(run("1\u00a0+\u202f1"), 2);
});

test("formula: the fields it uses, once each, in order", () => {
	const p = f.parseFormula("volume * entry + entry - commission - swap");
	assert.deepEqual(p.formula.fields, ["volume", "entry", "commission", "swap"]);
});

test("formula: an empty field gives no value, a division by zero no finite one", () => {
	assert.equal(run("entry * volume", { entry: 10, volume: null }), null);
	assert.equal(run("r_multiple * 2", {}), null);
	assert.equal(Number.isFinite(run("pnl / volume", { pnl: 5, volume: 0 })), false);
});

test("formula: code is refused, never run", () => {
	assert.deepEqual(refused("eval(1)"), { code: "name", at: 1, text: "eval" });
	assert.deepEqual(refused("process.exit()"), { code: "name", at: 1, text: "process" });
	assert.equal(refused("constructor").code, "name");
	assert.equal(refused("__proto__").code, "name");
	assert.deepEqual(refused("entry; alert"), { code: "char", at: 6, text: ";" });
	assert.equal(refused("`1`").code, "char");
	assert.equal(refused("entry[0]").code, "char");
	assert.equal(refused("a = 1").code, "name");
	assert.equal(refused("1 = 1").code, "char");
	assert.equal(refused("2 ** 3").code, "operand");
	assert.equal(refused("1e5").code, "name");
});

test("formula: each mistake has its reason and its place", () => {
	assert.deepEqual(refused(""), { code: "empty" });
	assert.deepEqual(refused("   "), { code: "empty" });
	assert.deepEqual(refused("0,003 * entry"), { code: "comma", at: 2 });
	assert.deepEqual(refused("1.2.3"), { code: "number", at: 1, text: "1.2.3" });
	assert.deepEqual(refused("2 +"), { code: "end" });
	assert.deepEqual(refused("(2 + 3"), { code: "close" });
	assert.deepEqual(refused("2 + 3)"), { code: "open", at: 6 });
	assert.deepEqual(refused("2 3"), { code: "operator", at: 3, text: "3" });
	assert.deepEqual(refused("entry volume"), { code: "operator", at: 7, text: "volume" });
	assert.deepEqual(refused("2(3)"), { code: "operator", at: 2, text: "(" });
	assert.deepEqual(refused("* 2"), { code: "operand", at: 1, text: "*" });
	assert.deepEqual(refused("()"), { code: "operand", at: 2, text: ")" });
	assert.deepEqual(refused("taxe"), { code: "name", at: 1, text: "taxe" });
	assert.deepEqual(refused("1".repeat(501)), { code: "long", max: 500 });
	assert.deepEqual(refused(`${"(".repeat(60)}1${")".repeat(60)}`), { code: "deep" });
	assert.deepEqual(refused(`${"-".repeat(60)}1`), { code: "deep" });
});

test("symbols: a list, case aside, * for any characters, nothing else special", () => {
	const ps = c.symbolPatterns("AAPL, *.US;  us30.cash");
	const ok = (s) => ps.some((p) => p.test(s));
	assert.ok(ok("AAPL") && ok("aapl") && ok("MSFT.US") && ok("US30.cash"));
	assert.ok(!ok("AAPLX") && !ok("MSFTxUS") && !ok("US30xcash"));
	assert.deepEqual(c.symbolPatterns(" , "), []);
});

test("property: a value, any item of a list, any filled value when none is wanted", () => {
	assert.equal(c.propertyMatches("Shares", "shares"), true);
	assert.equal(c.propertyMatches(["etf", "shares"], " shares "), true);
	assert.equal(c.propertyMatches(5, "5"), true);
	assert.equal(c.propertyMatches(true, "true"), true);
	assert.equal(c.propertyMatches("futures", "shares"), false);
	assert.equal(c.propertyMatches("x", ""), true);
	assert.equal(c.propertyMatches("", ""), false);
	assert.equal(c.propertyMatches(null, ""), false);
	assert.equal(c.propertyMatches(undefined, "shares"), false);
	assert.equal(c.propertyMatches({ a: 1 }, ""), false);
});

const trade = (day, symbol, o = {}) => ({ day, symbol, tags: o.tags ?? [], currency: o.currency ?? "EUR", pnl: o.pnl ?? 0, r: o.r ?? null, entry: "entry" in o ? o.entry : 100, exit: o.exit ?? null, volume: "volume" in o ? o.volume : 10, commission: o.commission ?? 0, swap: o.swap ?? 0, kind: o.kind ?? null });
const prop = (t, name) => (name === "asset_class" ? t.kind : undefined);
const formula = (text) => f.parseFormula(text).formula;
const calc = (o) => ({ ...c.EMPTY_CALC, formula: "0.003 * entry * volume", ...o });

const journal = [
	trade("2025-03-10", "AAPL", { kind: "shares", entry: 200, volume: 5 }),
	trade("2025-11-20", "MSFT", { kind: "shares", entry: 400, volume: 2 }),
	trade("2026-01-05", "AAPL", { kind: "shares", entry: 250, volume: 4 }),
	trade("2026-10-30", "NVDA", { kind: "shares", entry: 100, volume: 10 }),
	trade("2026-10-30", "ES", { kind: "futures", entry: 6000, volume: 1 }),
	trade("2026-11-02", "AAPL", { kind: "options", entry: 3, volume: 2 }),
];

test("calculation: a tax on shares only, by year, the latest year first", () => {
	const r = c.computeCalc(calc({ scope: "property", property: "asset_class", value: "shares" }), formula("0.003 * entry * volume"), journal, "2026-11-03", "EUR", prop);
	assert.equal(r.matched, 4);
	assert.equal(r.counted, 4);
	assert.deepEqual(r.periods.map((p) => [p.key, p.trades]), [["2026", 2], ["2025", 2]]);
	assert.ok(Math.abs(r.periods[0].total - 6) < 1e-9);
	assert.ok(Math.abs(r.periods[1].total - 5.4) < 1e-9);
	assert.equal(r.current.key, "2026");
	assert.ok(Math.abs(r.current.total - 6) < 1e-9);
});

test("calculation: by month, the current month even without a trade", () => {
	const r = c.computeCalc(calc({ period: "month" }), formula("volume"), journal, "2026-12-01", "EUR", prop);
	assert.deepEqual(r.current, { key: "2026-12", total: 0, trades: 0 });
	assert.deepEqual(r.periods.map((p) => p.key), ["2026-11", "2026-10", "2026-01", "2025-11", "2025-03"]);
	assert.equal(r.periods[1].total, 11);
});

test("calculation: symbols and tags choose the trades", () => {
	const bySymbol = c.computeCalc(calc({ scope: "symbols", symbols: "aapl" }), formula("1"), journal, "2026-11-03", "EUR", prop);
	assert.equal(bySymbol.counted, 3);
	const tagged = [trade("2026-01-02", "X", { tags: ["Breakout"] }), trade("2026-01-03", "Y", { tags: ["Range"] })];
	assert.equal(c.computeCalc(calc({ scope: "tag", tag: "#breakout" }), formula("1"), tagged, "2026-11-03", "EUR", prop).counted, 1);
	assert.equal(c.computeCalc(calc({ scope: "tag", tag: "" }), formula("1"), tagged, "2026-11-03", "EUR", prop).matched, 0);
	assert.equal(c.computeCalc(calc({ scope: "property", property: "" }), formula("1"), journal, "2026-11-03", "EUR", prop).matched, 0);
});

test("calculation: contract size, 1 when not given", () => {
	const one = [trade("2026-02-02", "AAPL.US", { entry: 200, volume: 0.5 })];
	assert.equal(c.computeCalc(calc({}), formula("entry * volume * contract_size"), one, "2026-11-03", "EUR", prop).current.total, 100);
	assert.equal(c.computeCalc(calc({ contractSize: 100 }), formula("entry * volume * contract_size"), one, "2026-11-03", "EUR", prop).current.total, 10000);
});

test("calculation: trades left out, and why", () => {
	const ts = [
		trade("2026-03-01", "A", { entry: null }),
		trade("2026-03-02", "B", { entry: null, volume: null }),
		trade("2026-03-03", "C", { volume: 0 }),
		trade("2026-03-04", "D", { currency: "USD" }),
		trade("2026-03-05", "E", { commission: -2.5, swap: -0.5, pnl: 40 }),
	];
	const r = c.computeCalc(calc({}), formula("(pnl + commission + swap) / volume + entry * 0"), ts, "2026-11-03", "EUR", prop);
	assert.equal(r.matched, 5);
	assert.equal(r.missingTrades, 2);
	assert.deepEqual(r.missing, { entry: 2, volume: 1 });
	assert.equal(r.invalid, 1);
	assert.equal(r.otherCurrency, 1);
	assert.equal(r.counted, 1);
	assert.equal(r.current.total, 3.7);
	const plain = c.computeCalc(calc({ money: false }), formula("1"), ts, "2026-11-03", "EUR", prop);
	assert.equal(plain.otherCurrency, 0);
	assert.equal(plain.counted, 5);
});
