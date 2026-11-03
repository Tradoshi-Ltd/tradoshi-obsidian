import { Modal, Setting, setIcon, type App } from "obsidian";
import { amount, colon, dateLabel, noonOf, num } from "../format";
import { locale, tradesLabel } from "../i18n";
import type TradoshiPlugin from "../main";
import { parseTyped } from "../manual/calc";
import type { DashTrade } from "../stats";
import { dayKey } from "../stats-advanced";
import { cardTitle, emptyCard, type Widget, type WidgetContext } from "../widgets/types";
import { computeCalc, EMPTY_CALC, fieldValues, inScope, type CalcConfig, type CalcPeriod, type CalcScope } from "./calc";
import { evaluate, FIELDS, parseFormula, type FormulaError } from "./formula";
import { ct } from "./text";

// Custom calculation cards: a formula of the trader's own over the trades he chooses,
// totalled by year or by month (a tax on shares, a fee, lots traded…). Free. Each card
// is a widget of its own, so it is turned on and ordered like the others; the first
// one is always in the list, the ones added from a card follow it.

export const CALC_WIDGET = "custom-calc";
const MODULE = "custom-calc";
/** Rows of the detail shown before "Show all". */
const ROWS = 12;

type CalcData = Record<string, CalcConfig>;

function calcs(plugin: TradoshiPlugin): CalcData {
	const v = plugin.moduleData<CalcData>(MODULE, {});
	return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

function configOf(plugin: TradoshiPlugin, id: string): CalcConfig | null {
	const saved = calcs(plugin)[id];
	return saved ? { ...EMPTY_CALC, ...saved } : null;
}

const fieldList = (): string => FIELDS.join(", ");

export function formulaErrorText(e: FormulaError): string {
	switch (e.code) {
		case "empty":
			return ct("errEmpty");
		case "long":
			return ct("errLong", { max: e.max });
		case "deep":
			return ct("errDeep");
		case "char":
			return ct("errChar", { text: e.text, at: e.at });
		case "comma":
			return ct("errComma", { at: e.at });
		case "number":
			return ct("errNumber", { text: e.text, at: e.at });
		case "name":
			return ct("errName", { text: e.text, at: e.at, fields: fieldList() });
		case "operand":
			return ct("errOperand", { text: e.text, at: e.at });
		case "operator":
			return ct("errOperator", { text: e.text, at: e.at });
		case "end":
			return ct("errEnd");
		case "close":
			return ct("errClose");
		case "open":
			return ct("errOpen", { at: e.at });
	}
}

/** Reads a property of the note of a trade; the sample journal has no notes. */
function propertyReader(app: App): (t: DashTrade, name: string) => unknown {
	return (t, name) => {
		const file = t.path ? app.vault.getFileByPath(t.path) : null;
		const fm = file ? app.metadataCache.getFileCache(file)?.frontmatter : undefined;
		if (!fm) return undefined;
		if (name in fm) return fm[name] as unknown;
		// Obsidian treats property names without regard to case.
		const key = Object.keys(fm).find((k) => k.toLowerCase() === name.toLowerCase());
		return key === undefined ? undefined : (fm[key] as unknown);
	};
}

function periodLabel(key: string, period: CalcPeriod): string {
	if (period === "year") return key;
	const label = new Date(noonOf(`${key}-01`)).toLocaleDateString(locale(), { month: "long", year: "numeric" });
	return label.charAt(0).toUpperCase() + label.slice(1);
}

function shown(v: number, config: CalcConfig, currency: string): string {
	return config.money ? amount(v, currency, 2) : num(v, 2);
}

class CalcModal extends Modal {
	private draft: CalcConfig;
	private sizeText: string;
	private status: HTMLElement | null = null;

	constructor(
		private readonly ctx: WidgetContext,
		private readonly id: string,
		private readonly saved: CalcConfig | null,
	) {
		super(ctx.app);
		this.draft = { ...(saved ?? EMPTY_CALC) };
		this.sizeText = this.draft.contractSize === null ? "" : String(this.draft.contractSize);
	}

	onOpen(): void {
		this.setTitle(ct("title"));
		this.modalEl.addClass("tradoshi-calc-modal");
		this.draw();
	}

	private draw(): void {
		const el = this.contentEl;
		el.empty();
		el.createEl("p", { cls: "setting-item-description", text: ct("hint") });
		new Setting(el).setName(ct("name")).addText((t) => t.setPlaceholder(ct("namePlaceholder")).setValue(this.draft.name).onChange((v) => (this.draft.name = v)));
		new Setting(el).setName(ct("trades")).addDropdown((d) =>
			d
				.addOptions({ all: ct("scopeAll"), symbols: ct("scopeSymbols"), tag: ct("scopeTag"), property: ct("scopeProperty") })
				.setValue(this.draft.scope)
				.onChange((v) => {
					this.draft.scope = v as CalcScope;
					this.draw();
				}),
		);
		const text = (name: string, desc: string, key: "symbols" | "tag" | "property" | "value", placeholder: string): void => {
			new Setting(el)
				.setName(name)
				.setDesc(desc)
				.addText((t) =>
					t
						.setPlaceholder(placeholder)
						.setValue(this.draft[key])
						.onChange((v) => {
							this.draft[key] = v;
							this.preview();
						}),
				);
		};
		if (this.draft.scope === "symbols") text(ct("symbols"), ct("symbolsDesc"), "symbols", "AAPL, MSFT, *.US");
		if (this.draft.scope === "tag") text(ct("tag"), ct("tagDesc"), "tag", this.ctx.data.trades.find((x) => x.tags.length)?.tags[0] ?? "");
		if (this.draft.scope === "property") {
			text(ct("property"), ct("propertyDesc"), "property", "asset_class");
			text(ct("value"), ct("valueDesc"), "value", "shares");
		}
		const formula = new Setting(el)
			.setName(ct("formula"))
			.setDesc(ct("formulaDesc", { fields: fieldList() }))
			.addText((t) => {
				t.inputEl.addClass("tradoshi-calc-input");
				t.inputEl.spellcheck = false;
				t.setPlaceholder("0.003 * entry * volume")
					.setValue(this.draft.formula)
					.onChange((v) => {
						this.draft.formula = v;
						this.preview();
					});
			});
		formula.settingEl.addClass("tradoshi-calc-formula-setting");
		this.status = el.createEl("p", { cls: "tradoshi-calc-status" });
		new Setting(el)
			.setName(ct("contractSize"))
			.setDesc(ct("contractSizeDesc"))
			.addText((t) => {
				t.inputEl.inputMode = "decimal";
				t.setPlaceholder("1")
					.setValue(this.sizeText)
					.onChange((v) => {
						this.sizeText = v;
						this.preview();
					});
			});
		new Setting(el).setName(ct("period")).addDropdown((d) =>
			d
				.addOptions({ year: ct("year"), month: ct("month") })
				.setValue(this.draft.period)
				.onChange((v) => (this.draft.period = v as CalcPeriod)),
		);
		new Setting(el)
			.setName(ct("showAs"))
			.setDesc(ct("showAsDesc"))
			.addDropdown((d) =>
				d
					.addOptions({ money: ct("asMoney", { c: this.ctx.currency }), number: ct("asNumber") })
					.setValue(this.draft.money ? "money" : "number")
					.onChange((v) => {
						this.draft.money = v === "money";
						this.preview();
					}),
			);
		const error = el.createEl("p", { cls: "tradoshi-xgoal-error tradoshi-calc-error" });
		const buttons = new Setting(el).addButton((b) =>
			b
				.setButtonText(ct("save"))
				.setCta()
				.onClick(() => {
					const problem = this.problem();
					if (problem) error.setText(problem);
					else void this.save();
				}),
		);
		if (this.saved) buttons.addButton((b) => b.setButtonText(ct("remove")).setDestructive().onClick(() => void this.remove()));
		this.preview();
	}

	private contractSize(): number | null {
		const v = this.sizeText.trim() ? parseTyped(this.sizeText) : null;
		return v !== null && v > 0 ? v : null;
	}

	/** The formula checked as it is typed, then its value on the latest trade it would count. */
	private preview(): void {
		const status = this.status;
		if (!status) return;
		status.empty();
		status.removeClass("is-error");
		if (!this.draft.formula.trim()) return;
		const parsed = parseFormula(this.draft.formula);
		if (!parsed.ok) {
			status.addClass("is-error");
			status.setText(formulaErrorText(parsed.error));
			return;
		}
		const prop = propertyReader(this.app);
		const kept = this.ctx.all.filter((t) => inScope(this.draft, t, prop) && (!this.draft.money || t.currency === this.ctx.currency));
		const last = kept[kept.length - 1];
		if (!last) {
			status.setText(ct("previewNone"));
			return;
		}
		const values = fieldValues(last, this.contractSize());
		const v = evaluate(parsed.formula.node, values);
		if (v === null) {
			status.setText(ct("previewMissing", { fields: parsed.formula.fields.filter((f) => values[f] === null).join(", ") }));
			return;
		}
		if (!Number.isFinite(v)) {
			status.setText(ct("invalidOne"));
			return;
		}
		const on = ct("previewOn", { symbol: last.symbol, date: dateLabel(last.at, { day: "numeric", month: "short", year: "numeric" }) });
		status.setText(`${on}${colon()}${shown(v, this.draft, this.ctx.currency)}`);
	}

	private problem(): string | null {
		const parsed = parseFormula(this.draft.formula);
		if (!parsed.ok) return formulaErrorText(parsed.error);
		if (this.draft.scope === "symbols" && !this.draft.symbols.trim()) return ct("needSymbols");
		if (this.draft.scope === "tag" && !this.draft.tag.trim()) return ct("needTag");
		if (this.draft.scope === "property" && !this.draft.property.trim()) return ct("needProperty");
		if (this.sizeText.trim() && this.contractSize() === null) return ct("badSize");
		return null;
	}

	private async save(): Promise<void> {
		const d = this.draft;
		const config: CalcConfig = {
			...d,
			name: d.name.trim(),
			formula: d.formula.trim(),
			symbols: d.scope === "symbols" ? d.symbols.trim() : "",
			tag: d.scope === "tag" ? d.tag.trim() : "",
			property: d.scope === "property" ? d.property.trim() : "",
			value: d.scope === "property" ? d.value.trim() : "",
			contractSize: this.contractSize(),
		};
		await this.ctx.plugin.saveModuleData(MODULE, { ...calcs(this.ctx.plugin), [this.id]: config });
		this.close();
		this.ctx.plugin.refreshDashboards();
	}

	private async remove(): Promise<void> {
		const plugin = this.ctx.plugin;
		const all = { ...calcs(plugin) };
		delete all[this.id];
		// A card added from another one leaves the layout; the first one stays, empty.
		if (this.id !== CALC_WIDGET) plugin.settings.layout = plugin.settings.layout.filter((x) => x.id !== this.id);
		await plugin.saveModuleData(MODULE, all);
		this.close();
		plugin.refreshDashboards();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

function renderCalc(card: HTMLElement, ctx: WidgetContext, id: string): void {
	const config = configOf(ctx.plugin, id);
	const head = cardTitle(card, config?.name || ct("title"));
	const icons = head.createDiv({ cls: "tradoshi-calc-icons" });
	const icon = (name: string, label: string, open: () => void): void => {
		const b = icons.createEl("button", { cls: "clickable-icon tradoshi-xgear", attr: { "aria-label": label } });
		setIcon(b, name);
		b.addEventListener("click", open);
	};
	const edit = (): void => new CalcModal(ctx, id, config).open();
	if (config) icon("plus", ct("addAnother"), () => new CalcModal(ctx, `${CALC_WIDGET}-${Date.now().toString(36)}`, null).open());
	icon("settings", config ? ct("edit") : ct("setUp"), edit);
	if (!config) {
		emptyCard(card, ct("emptyText"));
		card.createEl("button", { cls: "mod-cta", text: ct("setUp") }).addEventListener("click", edit);
		return;
	}
	const parsed = parseFormula(config.formula);
	if (!parsed.ok) {
		card.createEl("p", { cls: "tradoshi-xgoal-error", text: `${ct("unreadable")} ${formulaErrorText(parsed.error)}` });
		return;
	}
	const r = computeCalc(config, parsed.formula, ctx.all, dayKey(ctx.now), ctx.currency, propertyReader(ctx.app));
	const formula = (): void => void card.createDiv({ cls: "tradoshi-calc-formula", text: config.formula });
	if (!r.matched) {
		emptyCard(card, ct("noMatch"));
		formula();
		return;
	}

	const top = card.createDiv({ cls: "tradoshi-calc-top" });
	top.createDiv({ cls: "tradoshi-xstat-label", text: `${ct("total")} · ${periodLabel(r.current.key, config.period)}` });
	top.createDiv({ cls: "tradoshi-kpi-value", text: shown(r.current.total, config, ctx.currency) });
	top.createDiv({ cls: "tradoshi-muted tradoshi-calc-count", text: r.current.trades ? tradesLabel(r.current.trades) : ct("noTradeYet") });
	formula();

	if (r.periods.length) {
		const stateKey = `${id}:all`;
		const all = ctx.state[stateKey] === true;
		const table = card.createDiv({ cls: "tradoshi-scroll-x" }).createEl("table", { cls: "tradoshi-table tradoshi-calc-table" });
		const headRow = table.createEl("tr");
		headRow.createEl("th", { text: ct("colPeriod") });
		headRow.createEl("th", { cls: "tradoshi-num", text: ct("colTrades") });
		headRow.createEl("th", { cls: "tradoshi-num", text: ct("colTotal") });
		for (const p of all ? r.periods : r.periods.slice(0, ROWS)) {
			const row = table.createEl("tr", { cls: p.key === r.current.key ? "is-current" : "" });
			row.createEl("td", { text: periodLabel(p.key, config.period) });
			row.createEl("td", { cls: "tradoshi-num", text: String(p.trades) });
			row.createEl("td", { cls: "tradoshi-num", text: shown(p.total, config, ctx.currency) });
		}
		if (r.periods.length > ROWS) {
			card.createEl("button", { cls: "tradoshi-link-button", text: all ? ct("showLess") : ct("showAll", { n: r.periods.length }) }).addEventListener("click", () => {
				ctx.state[stateKey] = !all;
				ctx.redraw();
			});
		}
	}

	const note = (text: string): void => void card.createEl("p", { cls: "tradoshi-note tradoshi-calc-note", text });
	if (r.missingTrades) {
		const fields = Object.keys(r.missing).join(", ");
		note(r.missingTrades === 1 ? ct("leftOne", { fields }) : ct("leftMany", { n: r.missingTrades, fields }));
	}
	if (r.invalid) note(r.invalid === 1 ? ct("invalidOne") : ct("invalidMany", { n: r.invalid }));
	if (r.otherCurrency) note(r.otherCurrency === 1 ? ct("otherOne") : ct("otherMany", { n: r.otherCurrency }));
}

function calcWidget(plugin: TradoshiPlugin | null, id: string): Widget {
	return {
		id,
		title: () => {
			const name = plugin ? configOf(plugin, id)?.name : "";
			return name ? `${ct("title")} · ${name}` : ct("title");
		},
		size: "half",
		// The first card is turned on in Customize; one added from a card shows at once.
		defaultOn: id !== CALC_WIDGET,
		render: (card, ctx) => renderCalc(card, ctx, id),
	};
}

/** The first calculation card, as it stands in the list of widgets. */
export const customCalcWidget: Widget = calcWidget(null, CALC_WIDGET);

/** The calculation cards of this vault: the first one, then those added since, in order. */
export function calcWidgets(plugin: TradoshiPlugin): Widget[] {
	const added = Object.keys(calcs(plugin)).filter((id) => id.startsWith(`${CALC_WIDGET}-`));
	return [calcWidget(plugin, CALC_WIDGET), ...added.map((id) => calcWidget(plugin, id))];
}
