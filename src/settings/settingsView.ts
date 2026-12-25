import { historyMeta } from "../core/format";
import { reasonOf } from "../core/reason";
import { ACTIONS, findClashes, isGlobal, keysLabel, keysOf, recordedKeys, usedBy, type Action, type Bindings, type Platform, type PressedKeys } from "../core/shortcuts";
import { DATE_LOCALE, resolveUiLocale, type UiLocale } from "../core/uiLocale";
import { wordsFor } from "../core/words";
import { el } from "../ui/dom";
import type { HistoryItem, Settings, SettingsApi, SetupLine } from "./api";
import { settingsWords, type Pane, type SettingsWords } from "./settingsWords";
import { StoredSettings, type Change, type Draw } from "./storedSettings";

export interface SettingsView {
  /** Settings another window saved: later changes here are made on top of them. */
  update(next: Settings): void;
  show(pane: string): Promise<void>;
}

const PANES: readonly Pane[] = ["appearance", "shortcuts", "privacy", "history"];
const isPane = (pane: string): pane is Pane => (PANES as readonly string[]).includes(pane);

/** Each language by its own name, so a person who reads only that one finds it. */
const LANGUAGES: readonly [UiLocale, string][] = [["uz", "O'zbekcha"], ["en", "English"]];

const alert = (message: string): HTMLElement => el("p", { role: "alert", class: "alert" }, [message]);

const field = ([label, hint]: readonly [string, string], control: HTMLElement): HTMLElement =>
  el("label", { class: "field-row" }, [el("span", { class: "label" }, [label]), control, el("span", { class: "hint" }, [hint])]);

interface Saving {
  follow: (draw: Draw) => void;
  /** Saves one change; when it is refused, the reason shows under the control's row and the answer is false. */
  save: (change: Change, control: HTMLElement) => Promise<boolean>;
}

/** Says in view why a change was refused: under the control's row, or on top of the page now open when that row is gone. */
function explain(reason: string, control: HTMLElement, page: HTMLElement, words: SettingsWords): HTMLElement {
  const around = control.closest(".field-row");
  const row = around === null ? control : around;
  const said = alert(row.isConnected ? reason : words.notSaved(reason));
  if (row.isConnected) row.after(said);
  else page.prepend(said);
  said.scrollIntoView({ block: "nearest" });
  return said;
}

/** Why changes were refused, said where the person looks. */
class Refusals {
  private said: HTMLElement[] = [];
  /** Those said on a page that another one is about to replace. */
  private late: [string, HTMLElement][] = [];
  private loading = 0;

  constructor(
    private readonly page: HTMLElement,
    private readonly words: () => SettingsWords,
  ) {}

  clear(): void {
    for (const said of this.said) said.remove();
    this.said = [];
    this.late = [];
  }

  say(reason: string, control: HTMLElement): void {
    this.sayAgainIfReplaced(reason, control);
    this.said.push(explain(reason, control, this.page, this.words()));
  }

  /** Replaces the page once `load` is done, and says again there what was refused meanwhile. */
  async whileLoading(load: () => Promise<void>): Promise<void> {
    this.loading += 1;
    try {
      await load();
    } finally {
      this.loading -= 1;
    }
    if (this.loading > 0) return;
    for (const [reason, control] of this.late.splice(0)) this.say(reason, control);
  }

  private sayAgainIfReplaced(reason: string, control: HTMLElement): void {
    if (this.loading > 0) this.late.push([reason, control]);
  }
}

/** One choice out of a few, side by side in one row. */
function segments<K extends "appearance" | "defaultView">(name: K, [label, hint]: readonly [string, string], options: Record<Settings[K], string>, { follow, save }: Saving): HTMLElement {
  const buttons = (Object.entries(options) as [Settings[K], string][]).map(([value, text]) => {
    const input = el("input", { type: "radio", name, value });
    follow((stored) => (input.checked = value === stored[name]));
    input.addEventListener("change", () => input.checked && void save(() => ({ [name]: value }), input));
    return el("label", {}, [input, el("span", {}, [text])]);
  });
  return el("div", { class: "field-row" }, [
    el("span", { class: "label" }, [label]),
    el("div", { class: "segments", role: "radiogroup", "aria-label": label, "aria-describedby": `${name}-hint` }, buttons),
    el("span", { class: "hint", id: `${name}-hint` }, [hint]),
  ]);
}

/** Why, when this very key has another action already under another name: by its place, from an earlier version. */
function usedElsewhere(action: Action, pressed: PressedKeys, bindings: Bindings, platform: Platform, words: SettingsWords): string | null {
  const now = usedBy(pressed, bindings, platform);
  return now === undefined || now === action ? null : words.usedBy(keysLabel(pressed.letter, platform), [words.actions[now]]);
}

/** Why these keys cannot be bound to the action, or `null` when they can. */
function refusal(action: Action, pressed: PressedKeys, bindings: Bindings, platform: Platform, words: SettingsWords): string | null {
  const keys = recordedKeys(action, pressed, platform);
  if (isGlobal(action) && !keys.includes("+")) return words.needsModifier;
  const clash = findClashes({ ...bindings, [action]: keys })[0];
  if (clash === undefined) return usedElsewhere(action, pressed, bindings, platform, words);
  return words.usedBy(keysLabel(clash.keys, platform), clash.actions.map((a) => words.actions[a]));
}

/** Tab alone moves on to the next control, so it is not recorded. */
const isLeaving = (keys: string): boolean => keys === "Tab" || keys === "Shift+Tab";

/** A button that shows an action's keys; click it, then press new keys. Esc or leaving it cancels. */
function keyRecorder(action: Action, shown: string, words: SettingsWords, pressed: (keys: PressedKeys) => void): HTMLButtonElement {
  const button = el("button", { type: "button", class: "btn key-recorder", "data-action": action }, [shown]);
  let recording = false;
  const showKeys = (text: string, listening: boolean): void => {
    recording = listening;
    button.textContent = text;
  };
  button.addEventListener("click", () => {
    showKeys(words.pressKeys, true);
    button.focus(); // WebKit on a Mac gives a clicked button no focus, and the keys go elsewhere.
  });
  button.addEventListener("blur", () => recording && showKeys(shown, false));
  button.addEventListener("keydown", (event) => {
    const keys = recording && !event.isComposing && event.keyCode !== 229 ? keysOf(event) : null;
    if (keys === null) return;
    showKeys(shown, false);
    if (isLeaving(keys.place)) return;
    event.preventDefault();
    if (keys.place !== "Escape") pressed(keys);
  });
  return button;
}

interface ShortcutRow {
  action: Action;
  shown: string;
  changed: boolean;
  record: (action: Action, keys: PressedKeys) => void;
  reset: (action: Action) => void;
}

/** One action's row: its name, its keys to record, and a way back to its default when it was changed. */
function shortcutRow({ action, shown, changed, record, reset }: ShortcutRow, words: SettingsWords): HTMLElement {
  const parts: HTMLElement[] = [el("span", { class: "label" }, [words.actions[action]]), keyRecorder(action, shown, words, (keys) => record(action, keys))];
  if (changed) {
    const button = el("button", { type: "button", class: "btn link" }, [words.reset]);
    button.addEventListener("click", () => reset(action));
    parts.push(button);
  }
  return el("div", { class: "field-row shortcut-row" }, parts);
}

interface PrivateModeDeps extends Saving {
  running: () => Promise<string[]>;
  words: SettingsWords;
}

/** The Private mode switch and, while it is on, the app it shares. */
function privateModeRows({ follow, save, running, words }: PrivateModeDeps): HTMLElement[] {
  const input = el("input", { type: "checkbox" });
  const shared = el("div", { "data-part": "shared-app" });
  let drawShared: Draw = () => {};
  input.addEventListener("change", () => {
    const privateMode = input.checked;
    void save(() => ({ privateMode }), input);
  });
  follow((stored) => {
    input.checked = stored.privateMode;
    if (!stored.privateMode) shared.replaceChildren();
    else if (!shared.hasChildNodes()) drawShared = addSharedApp(shared, stored, running(), save, words);
    drawShared(stored);
  });
  return [field(words.privateMode, input), shared];
}

/** Adds the choice of the running app to share, with the app picked earlier on top when it is not running now. */
function addSharedApp(into: HTMLElement, initial: Settings, running: Promise<string[]>, save: Saving["save"], words: SettingsWords): Draw {
  const select = el("select");
  const row = field(words.sharedApp, select);
  let stored = initial;
  let apps: string[] = [];
  const draw: Draw = (next) => {
    stored = next;
    const picked = stored.privateApp;
    const names = picked === null || apps.includes(picked) ? apps : [picked, ...apps];
    select.replaceChildren(el("option", { value: "" }, [words.pickApp]), ...names.map((name) => el("option", { value: name }, [name])));
    select.value = picked === null ? "" : picked;
  };
  running.then(
    (found) => {
      apps = found;
      draw(stored);
    },
    (error: unknown) => row.after(alert(reasonOf(error))),
  );
  select.addEventListener("change", () => {
    const privateApp = select.value === "" ? null : select.value;
    void save(() => ({ privateApp }), select);
  });
  into.append(row);
  return draw;
}

/** A permission that is off needs no more words than what to do; about the rest, the core says what is wrong. */
const saysWhy = (name: string): boolean => !name.endsWith("_permission");

/** What was checked and how it is; with what is wrong and what to do only when something is to be done. */
function setupRow({ name, status, text, fix }: SetupLine, words: SettingsWords): HTMLElement {
  const known = words.setupNames[name];
  const help = status === "ok" ? null : (words.setupFixes[name] ?? fix);
  const why = status !== "ok" && known !== undefined && saysWhy(name) ? [text] : [];
  return el("div", { class: status === "ok" ? "ok" : "warn", "data-row": name }, [
    el("p", {}, [`${words.setupStatus[status]} · ${known ?? text}`]),
    ...[...why, ...(help === null ? [] : [help])].map((line) => el("p", { class: "hint" }, [line])),
  ]);
}

/** Looks at the helper and its permissions when the person asks. */
function setupCheck(api: SettingsApi, words: SettingsWords): HTMLElement {
  const run = el("button", { type: "button", class: "btn" }, [words.check]);
  const results = el("div", { role: "status" });
  run.addEventListener("click", async () => {
    run.disabled = true;
    results.textContent = words.checking;
    try {
      results.replaceChildren(...(await api.checkSetup()).map((line) => setupRow(line, words)));
    } catch (error) {
      results.textContent = reasonOf(error);
    } finally {
      run.disabled = false;
    }
  });
  return el("div", { "data-part": "setup-check" }, [el("h3", {}, [words.setupCheck]), run, results]);
}

/** Which copy this is, and whose work it stands on. */
async function aboutLine(api: SettingsApi, words: SettingsWords): Promise<HTMLElement> {
  const version = await api.version().catch(() => "");
  return el("footer", { class: "about hint", "data-part": "about" }, [
    el("p", {}, [`Dastyor ${version}`.trimEnd()]),
    el("p", {}, [words.basedOn]),
  ]);
}

/** The Settings window. It reads and writes through the api and holds no rules of its own beyond checking input. */
export async function createSettingsView(root: HTMLElement, api: SettingsApi, initial: string): Promise<SettingsView> {
  const stored = new StoredSettings(await api.load(), (next) => api.save(next));
  const follow = (draw: Draw): void => stored.follow(draw);
  const locale = (): UiLocale => resolveUiLocale(stored.now.uiLanguage);
  const words = (): SettingsWords => settingsWords(locale());
  let pane: Pane = isPane(initial) ? initial : "appearance";
  const body = el("section", { class: "pane" });
  const nav = el("nav");
  root.replaceChildren(el("div", { class: "settings" }, [nav, body]));

  const refusals = new Refusals(body, words);
  const save = async (change: Change, control: HTMLElement): Promise<boolean> => {
    refusals.clear();
    try {
      await stored.change(change);
      return true;
    } catch (error) {
      refusals.say(reasonOf(error), control);
      return false;
    }
  };

  type Switch = "confirmRisky" | "confirmAll" | "pauseOnInput" | "keepHistory" | "mcpEnabled" | "showShortcutHints";
  const toggle = (labelled: readonly [string, string], key: Switch): HTMLElement => {
    const input = el("input", { type: "checkbox" });
    follow((now) => (input.checked = now[key]));
    input.addEventListener("change", () => {
      const on = input.checked;
      void save(() => ({ [key]: on }), input);
    });
    return field(labelled, input);
  };

  /** The Start at login switch. The system's login item is its only state, so it asks the system each time it is drawn. */
  const startAtLoginRow = async (): Promise<HTMLElement> => {
    const { startAtLogin: labelled, notAvailable, loginUnchanged } = words();
    const row = el("div", { "data-part": "start-at-login" });
    /** Draws what the system says and returns it, or null when the system cannot be read. */
    const fill = async (): Promise<boolean | null> => {
      const input = el("input", { type: "checkbox" });
      let on: boolean;
      try {
        on = await api.startAtLogin();
      } catch (error) {
        input.disabled = true;
        row.replaceChildren(field([labelled[0], notAvailable(reasonOf(error))], input));
        return null;
      }
      input.checked = on;
      input.addEventListener("change", async () => {
        refusals.clear();
        const asked = input.checked;
        // Locked until fill() draws a fresh switch, so a second change cannot be compared with the first one's answer.
        input.disabled = true;
        try {
          await api.setStartAtLogin(asked);
        } catch (error) {
          await fill();
          refusals.say(reasonOf(error), row);
          return;
        }
        // The system can accept a change and keep the item as it was, for example one it cannot remove.
        const now = await fill();
        if (now !== null && now !== asked) refusals.say(loginUnchanged(now), row);
      });
      row.replaceChildren(field(labelled, input));
      return on;
    };
    await fill();
    return row;
  };

  const panes: Record<Pane, (into: HTMLElement, words: SettingsWords) => Promise<void>> = {
    async appearance(into, words) {
      into.append(
        segments("appearance", words.barPosition, words.barPlaces, { follow, save }),
        segments("defaultView", words.whileRunning, words.views, { follow, save }),
        await startAtLoginRow(),
        await aboutLine(api, words),
      );
    },
    async shortcuts(into, words) {
      const bindings = (await api.bindings()) as Bindings;
      const platform = api.platform();
      const recorderOf = (action: Action): HTMLElement => into.querySelector(`[data-action="${action}"]`) as HTMLElement;
      const store = async (action: Action, change: (shortcuts: Record<string, string>) => Record<string, string>): Promise<void> => {
        if (await save((now) => ({ shortcuts: change(now.shortcuts) }), recorderOf(action))) await show("shortcuts");
      };
      const record = (action: Action, pressed: PressedKeys): void => {
        refusals.clear();
        const refused = refusal(action, pressed, bindings, platform, words);
        if (refused !== null) return refusals.say(refused, recorderOf(action));
        void store(action, (shortcuts) => ({ ...shortcuts, [action]: recordedKeys(action, pressed, platform) }));
      };
      const reset = (action: Action): void => void store(action, ({ [action]: _dropped, ...rest }) => rest);
      const row = (action: Action): HTMLElement => {
        const shown = bindings[action] === "" ? words.notSet : keysLabel(bindings[action], platform);
        return shortcutRow({ action, shown, changed: action in stored.now.shortcuts, record, reset }, words);
      };
      into.append(
        el("h3", {}, [words.anywhere]),
        ...ACTIONS.filter(isGlobal).map(row),
        el("p", { class: "hint" }, [words.stopKeys]),
        el("h3", {}, [words.inPanel]),
        ...ACTIONS.filter((action) => !isGlobal(action)).map(row),
        el("p", { class: "hint" }, [words.panelKeys]),
        toggle(words.showHints, "showShortcutHints"),
      );
    },
    async privacy(into, words) {
      into.append(
        toggle(words.confirmRisky, "confirmRisky"),
        toggle(words.confirmAll, "confirmAll"),
        toggle(words.pauseOnInput, "pauseOnInput"),
        ...privateModeRows({ follow, save, running: () => api.runningApps(), words }),
        toggle(words.keepHistory, "keepHistory"),
        toggle(words.mcp, "mcpEnabled"),
        setupCheck(api, words),
      );
    },
    async history(into, words) {
      const list = el("ul", { "data-part": "history", class: "history" });
      const { outcomes } = wordsFor(locale());
      const fill = (entries: HistoryItem[]): void => {
        if (entries.length === 0) return list.replaceChildren(el("li", { class: "empty" }, [words.noTasks]));
        list.replaceChildren(
          ...entries.map((entry) =>
            el("li", { "data-outcome": entry.outcome }, [
              el("span", { class: "request" }, [entry.request]),
              el("span", { class: "summary" }, [entry.summary || (outcomes[entry.outcome] ?? entry.outcome)]),
              el("span", { class: "meta" }, [historyMeta(entry.steps, entry.durationMs, locale())]),
              el("span", { class: "when" }, [new Date(entry.atMs).toLocaleString(DATE_LOCALE[locale()])]),
            ]),
          ),
        );
      };
      const clear = el("button", { type: "button", class: "btn" }, [words.clearHistory]);
      clear.addEventListener("click", async () => {
        await api.clearHistory();
        fill([]);
      });
      fill(await api.history());
      into.append(list, clear);
    },
  };

  const brand = el("div", { class: "brand" }, [
    el("img", { src: "/brand/logo.svg", alt: "", width: "28", height: "28" }),
    el("span", {}, ["Dastyor"]),
  ]);

  let displayed = locale();
  const languageLabel = el("span");
  const uiLanguage = el("select", { name: "uiLanguage" }, LANGUAGES.map(([value, name]) => el("option", { value }, [name])));
  uiLanguage.addEventListener("change", async () => {
    const picked = resolveUiLocale(uiLanguage.value);
    uiLanguage.disabled = true;
    try {
      if (await save(() => ({ uiLanguage: picked }), uiLanguage)) await refreshLanguage();
    } finally {
      uiLanguage.value = locale();
      uiLanguage.disabled = false;
    }
  });

  const refreshLanguage = async (): Promise<void> => {
    if (locale() === displayed) return;
    displayed = locale();
    await render();
  };

  let revision = 0;
  const render = async (): Promise<void> => {
    const current = ++revision;
    const drawn = pane;
    const said = words();
    root.lang = displayed;
    nav.setAttribute("aria-label", said.settings);
    languageLabel.textContent = said.language;
    uiLanguage.value = displayed;
    nav.replaceChildren(
      brand,
      ...PANES.map((id) => {
        const item = el("button", { type: "button", class: "nav-item" }, [said.panes[id]]);
        if (id === pane) item.setAttribute("aria-current", "page");
        item.addEventListener("click", () => void show(id));
        return item;
      }),
      el("label", { class: "ui-language" }, [languageLabel, uiLanguage]),
    );
    const content = el("div", { class: "pane-body" });
    const shown = stored.startPage();
    await refusals.whileLoading(async () => {
      await panes[drawn](content, said);
      if (current !== revision) return; // another page was asked for meanwhile
      body.replaceChildren(el("h1", {}, [said.panes[drawn]]), content);
      shown();
    });
  };

  const show = async (next: string): Promise<void> => {
    pane = isPane(next) ? next : "appearance";
    await render();
  };

  await render();
  return {
    show,
    update(next) {
      stored.update(next);
      void refreshLanguage();
    },
  };
}
