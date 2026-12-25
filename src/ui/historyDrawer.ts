import { historyMeta, historyWhen } from "../core/format";
import type { UiLocale } from "../core/uiLocale";
import { wordsFor } from "../core/words";
import type { HistoryItem } from "../settings/api";
import { reasonOf } from "../core/reason";
import { el, setAttr, setShown } from "./dom";
import { MODES } from "./modes";

/** Reads the finished tasks, newest first. */
export type ReadHistory = () => Promise<HistoryItem[]>;

interface Row {
  node: HTMLElement;
  head: HTMLElement;
  body: HTMLElement;
}

/** The finished tasks, inside the panel: one line each, and one at a time opened in full. */
export class HistoryDrawer {
  readonly node = el("ul", { class: "drawer past", "data-part": "history-drawer" });
  private rows: Row[] = [];
  private shown = false;
  private locale: UiLocale = "uz";
  private busy = false;

  constructor(private readonly read: ReadHistory) {}

  update(shown: boolean, busy: boolean, locale: UiLocale): void {
    const changed = locale !== this.locale;
    this.locale = locale;
    setAttr(this.node, "aria-label", wordsFor(locale).panel.history[0]);
    setShown(this.node, shown);
    const ended = this.busy && !busy;
    this.busy = busy;
    if (shown && ((ended && !this.inUse()) || !this.shown || changed)) void this.load();
    this.shown = shown;
  }

  /** A row the person reads, or has the keyboard on, stays until the drawer opens again. */
  private inUse(): boolean {
    return this.node.contains(document.activeElement) || this.rows.some((row) => !row.body.hidden);
  }

  private async load(): Promise<void> {
    // A task that just ended is kept right after this draw.
    await Promise.resolve();
    try {
      this.fill(await this.read());
    } catch (error) {
      this.say(wordsFor(this.locale).historyUnread(reasonOf(error)));
    }
  }

  private say(words: string): void {
    this.rows = [];
    this.node.replaceChildren(el("li", { class: "past-empty" }, [words]));
  }

  private fill(items: HistoryItem[]): void {
    if (items.length === 0) return this.say(wordsFor(this.locale).noTasks);
    this.rows = items.map((item) => this.row(item));
    this.node.replaceChildren(...this.rows.map((row) => row.node));
  }

  private row(item: HistoryItem): Row {
    const words = wordsFor(this.locale);
    const head = el("button", { type: "button", class: "past-head", "aria-expanded": "false" }, [
      el("span", { class: "past-dot", "aria-hidden": "true" }),
      el("span", { class: "past-request" }, [item.request]),
      el("span", { class: "past-when" }, [historyWhen(item.atMs, Date.now(), this.locale)]),
    ]);
    const known = MODES.find(({ mode }) => mode === item.mode);
    const mode = known === undefined ? item.mode : words.modes[known.mode].label;
    const body = el("div", { class: "past-body" }, [
      el("p", { class: "past-summary" }, [item.summary || (words.outcomes[item.outcome] ?? item.outcome)]),
      el("p", { class: "past-meta" }, [`${mode} · ${historyMeta(item.steps, item.durationMs, this.locale)}`]),
    ]);
    body.hidden = true;
    const row = { node: el("li", { "data-outcome": item.outcome }, [head, body]), head, body };
    head.addEventListener("click", () => this.open(row.body.hidden ? row : null));
    return row;
  }

  private open(chosen: Row | null): void {
    for (const row of this.rows) {
      setAttr(row.head, "aria-expanded", String(row === chosen));
      setShown(row.body, row === chosen);
    }
  }
}
