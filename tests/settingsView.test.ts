import { beforeEach, describe, expect, it } from "vitest";
import { defaultBindings, type Platform } from "../src/core/shortcuts";
import type { HistoryItem, Settings, SettingsApi, SetupLine } from "../src/settings/api";
import { createSettingsView, type SettingsView } from "../src/settings/settingsView";

new Date(0).toLocaleString(); // The first call loads the locale's data: on a slow runner that is longer than a test may take.

/** The core's defaults, but in English. */
const DEFAULTS: Settings = {
  uiLanguage: "en",
  appearance: "pill",
  defaultView: "pill",
  mode: "act",
  confirmRisky: true,
  confirmAll: false,
  pauseOnInput: true,
  privateMode: false,
  privateApp: null,
  keepHistory: true,
  mcpEnabled: true,
  shortcuts: {},
  showShortcutHints: true,
  setupSeen: true,
};

class FakeApi implements SettingsApi {
  settings: Settings = structuredClone(DEFAULTS);
  saved: Settings[] = [];
  rejectWith: string | null = null;
  entries: HistoryItem[] = [];
  async load() {
    return structuredClone(this.settings);
  }
  async save(settings: Settings) {
    if (this.rejectWith !== null) throw new Error(this.rejectWith);
    this.saved.push(settings);
    this.settings = structuredClone(settings);
  }
  async bindings() {
    return { ...defaultBindings("mac"), ...this.settings.shortcuts };
  }
  os: Platform = "mac";
  platform() {
    return this.os;
  }
  async history() {
    return this.entries;
  }
  async clearHistory() {
    this.entries = [];
  }
  apps: string[] = ["Mail", "Notes"];
  appsError: Error | string | null = null;
  async runningApps() {
    if (this.appsError !== null) throw this.appsError;
    return this.apps;
  }
  setupRows: SetupLine[] | Error = [];
  setupChecks = 0;
  async checkSetup() {
    this.setupChecks += 1;
    if (this.setupRows instanceof Error) throw this.setupRows;
    return this.setupRows;
  }
  copy: string | Error = "0.1.0";
  async version() {
    if (this.copy instanceof Error) throw this.copy;
    return this.copy;
  }
  /** The login item as the system holds it; an Error when the system cannot be read. */
  loginItem: boolean | Error = false;
  loginItemRefusal: string | null = null;
  /** The system accepts a change without error and keeps the item as it was. */
  loginItemKeeps = false;
  loginItemSets: boolean[] = [];
  loginItemReads = 0;
  async startAtLogin() {
    this.loginItemReads += 1;
    if (this.loginItem instanceof Error) throw this.loginItem;
    return this.loginItem;
  }
  async setStartAtLogin(on: boolean) {
    this.loginItemSets.push(on);
    if (this.loginItemRefusal !== null) throw new Error(this.loginItemRefusal);
    if (!this.loginItemKeeps) this.loginItem = on;
  }
}

let root: HTMLElement;
let api: FakeApi;
let view: SettingsView;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const open = async (pane: string) => {
  view = await createSettingsView(root, api, pane);
  await flush();
};
const text = () => root.textContent ?? "";
const byLabel = <T extends HTMLElement>(label: string): T => {
  const found = [...root.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(label));
  const control = found?.querySelector("input, select") ?? null;
  if (control === null) throw new Error(`no control labelled ${label}`);
  return control as T;
};
const button = (name: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
  if (found === undefined) throw new Error(`no button ${name}`);
  return found;
};
const change = (input: HTMLInputElement, value: string | boolean) => {
  if (typeof value === "boolean") input.checked = value;
  else input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

beforeEach(() => {
  document.body.innerHTML = '<main id="root"></main>';
  root = document.getElementById("root") as HTMLElement;
  api = new FakeApi();
  Element.prototype.scrollIntoView = () => {}; // jsdom has no layout, so it has none
});

describe("navigation", () => {
  it("lists every pane and marks the open one", async () => {
    await open("appearance");
    const items = [...root.querySelectorAll("nav button")].map((b) => b.textContent);
    expect(items).toEqual(["Appearance", "Shortcuts", "Privacy and safety", "History"]);
    expect(root.querySelector("nav [aria-current=page]")?.textContent).toBe("Appearance");
  });

  it("switches pane from the list", async () => {
    await open("appearance");
    button("History").click();
    await flush();
    expect(root.querySelector("h1")?.textContent).toBe("History");
  });

  it("lists the Background mode shortcut with the other modes", async () => {
    await open("shortcuts");
    expect(text()).toContain("Background mode");
  });

  it("shows a mode whose default key another shortcut took as not set", async () => {
    api.bindings = async () => ({ ...defaultBindings("mac"), history: "Cmd+4", modeGuide: "" });
    await open("shortcuts");
    expect(root.querySelector<HTMLButtonElement>('[data-action="modeGuide"]')?.textContent).toBe("Not set (its key is taken)");
  });

  it("can be told to show a pane", async () => {
    await open("appearance");
    await view.show("shortcuts");
    expect(root.querySelector("h1")?.textContent).toBe("Shortcuts");
  });

  it("falls back to Appearance for an unknown pane, such as one of an earlier version", async () => {
    await open("models");
    expect(root.querySelector("h1")?.textContent).toBe("Appearance");
    await view.show("history");
    await view.show("voice");
    expect(root.querySelector("h1")?.textContent).toBe("Appearance");
  });

  it("shows the page asked for last, whichever is read first", async () => {
    await open("appearance");
    const { history } = api;
    let answer: () => void = () => {};
    api.history = () => new Promise((done) => (answer = () => done(history.call(api))));
    const slow = view.show("history");
    await view.show("privacy");
    answer();
    await slow;
    expect([root.querySelector("h1")?.textContent, root.querySelector("nav [aria-current=page]")?.textContent]).toEqual(["Privacy and safety", "Privacy and safety"]);
  });
});

describe("the setup check", () => {
  const rows = (): string[][] => [...root.querySelectorAll<HTMLElement>("[data-row]")].map((row) => [...row.querySelectorAll("p")].map((line) => line.textContent ?? ""));
  const check = async (): Promise<void> => {
    button("Check setup").click();
    await flush();
  };

  it("looks only when the person asks, and shows what is in order in one line", async () => {
    api.setupRows = [
      { name: "agent_runtime", status: "ok", text: "The helper answers (computer-use 1.2).", fix: null },
      { name: "accessibility_permission", status: "ok", text: "On.", fix: null },
    ];
    await open("privacy");
    expect(api.setupChecks).toBe(0);
    await check();
    expect(rows()).toEqual([["OK · Dastyor's helper program"], ["OK · Accessibility permission"]]);
  });

  it("says what to do about a permission that is off, and what is wrong with the helper", async () => {
    api.setupRows = [
      { name: "agent_runtime", status: "missing", text: "The helper ended with code 1.", fix: "Run it again." },
      { name: "screen_recording_permission", status: "missing", text: "Screen recording is off.", fix: "Turn it on." },
      { name: "permissions", status: "warn", text: "macOS did not answer.", fix: "Try again." },
    ];
    await open("privacy");
    await check();
    expect(rows()).toEqual([
      ["Action needed · Dastyor's helper program", "The helper ended with code 1.", "Reinstall Dastyor."],
      ["Action needed · Screen Recording permission", expect.stringContaining("Turn on Dastyor Helper in System Settings")],
      ["Check · macOS permissions", "macOS did not answer.", "Try again."],
    ]);
  });

  it("shows a line it does not know as the core wrote it", async () => {
    api.setupRows = [{ name: "disk", status: "warn", text: "The disk is almost full.", fix: "Free some space." }];
    await open("privacy");
    await check();
    expect(rows()).toEqual([["Check · The disk is almost full.", "Free some space."]]);
  });

  it("checks once at a time, says so, and says why it could not check", async () => {
    await open("privacy");
    let refuse: (error: Error) => void = () => {};
    api.checkSetup = () => new Promise((_, reject) => (refuse = reject));
    await check();
    expect([button("Check setup").disabled, root.querySelector("[data-part=setup-check] [role=status]")?.textContent]).toEqual([true, "Checking…"]);
    refuse(new Error("The helper could not be started"));
    await flush();
    expect([button("Check setup").disabled, root.querySelector("[data-part=setup-check] [role=status]")?.textContent]).toEqual([false, "The helper could not be started"]);
  });
});

describe("appearance", () => {
  it("opens the bar at the top of the screen", async () => {
    await open("appearance");
    expect(byLabel<HTMLInputElement>("Top of screen").checked).toBe(true);
    expect(byLabel<HTMLInputElement>("Under the menu bar icon").checked).toBe(false);
  });

  it("moves the bar", async () => {
    await open("appearance");
    change(byLabel("Under the menu bar icon"), true);
    await flush();
    expect(api.saved.at(-1)).toMatchObject({ appearance: "popover" });
  });

  it("shows the current step unless you choose all steps, and says when that applies", async () => {
    await open("appearance");
    expect(byLabel<HTMLInputElement>("Current step").checked).toBe(true);
    expect(text()).toContain("Applies to the next task.");
    change(byLabel("All steps"), true);
    await flush();
    expect(api.saved.at(-1)?.defaultView).toBe("panel");
  });

  it("says at the bottom which version this is and whose work it stands on", async () => {
    await open("appearance");
    const about = root.querySelector("[data-part=about]");
    expect([...about!.querySelectorAll("p")].map((line) => line.textContent)).toEqual([
      "Dastyor 0.1.0",
      "Based on openSkydive (ThinkFlowLab) and openJiuwen computer-use, Apache-2.0",
    ]);
    expect(about?.parentElement?.lastElementChild).toBe(about);
  });

  it("still names the work it stands on when the version cannot be read", async () => {
    api.copy = new Error("not allowed");
    await open("appearance");
    expect(root.querySelector("[data-part=about]")?.textContent).toContain("DastyorBased on openSkydive (ThinkFlowLab)");
    expect(root.querySelector("[role=alert]")).toBeNull();
  });
});

describe("start at login", () => {
  const LABEL = "Start at login";
  const box = () => byLabel<HTMLInputElement>(LABEL);

  it("is off when the system has no login item", async () => {
    await open("appearance");
    expect(box().checked).toBe(false);
    expect(box().disabled).toBe(false);
    expect(text()).toContain("Opens Dastyor when you sign in. No task starts.");
  });

  it("is on when the system has the login item", async () => {
    api.loginItem = true;
    await open("appearance");
    expect(box().checked).toBe(true);
  });

  it("adds the login item when switched on and shows what the system then says", async () => {
    await open("appearance");
    expect(api.loginItemReads).toBe(1);
    change(box(), true);
    await flush();
    expect(api.loginItemSets).toEqual([true]);
    expect(api.loginItemReads).toBe(2);
    expect(box().checked).toBe(true);
    expect(root.querySelector("[role=alert]")).toBeNull();
  });

  it("says so when the system accepts switching on but keeps the item off", async () => {
    api.loginItemKeeps = true;
    await open("appearance");
    change(box(), true);
    await flush();
    expect(api.loginItemSets).toEqual([true]);
    expect(box().checked).toBe(false);
    expect(root.querySelector("[role=alert]")?.textContent).toBe("The system did not change Start at login. It is still off.");
  });

  it("says so when the system accepts switching off but keeps the item on", async () => {
    api.loginItem = true;
    api.loginItemKeeps = true;
    await open("appearance");
    change(box(), false);
    await flush();
    expect(api.loginItemSets).toEqual([false]);
    expect(box().checked).toBe(true);
    expect(root.querySelector("[role=alert]")?.textContent).toBe("The system did not change Start at login. It is still on.");
  });

  it("ignores a second click until the system has answered the first", async () => {
    await open("appearance");
    // A click, not the change helper: a disabled checkbox ignores a click but not a dispatched event.
    box().click();
    box().click();
    await flush();
    expect(api.loginItemSets).toEqual([true]);
    expect(box().checked).toBe(true);
    expect(box().disabled).toBe(false);
    expect(root.querySelector("[role=alert]")).toBeNull();
  });

  it("clears an earlier refusal once a change works", async () => {
    api.loginItemRefusal = "Access is denied. (os error 5)";
    await open("appearance");
    change(box(), true);
    await flush();
    expect(root.querySelector("[role=alert]")).not.toBeNull();
    api.loginItemRefusal = null;
    change(box(), true);
    await flush();
    expect(box().checked).toBe(true);
    expect(root.querySelector("[role=alert]")).toBeNull();
  });

  it("removes the login item when switched off", async () => {
    api.loginItem = true;
    await open("appearance");
    change(box(), false);
    await flush();
    expect(api.loginItemSets).toEqual([false]);
    expect(box().checked).toBe(false);
  });

  it("shows the system's refusal and what the system still says", async () => {
    api.loginItemRefusal = "Access is denied. (os error 5)";
    await open("appearance");
    change(box(), true);
    await flush();
    expect(root.querySelector("[role=alert]")?.textContent).toBe("Access is denied. (os error 5)");
    expect(box().checked).toBe(false);
  });

  it("is greyed out with the reason when the system cannot be read, and the rest of the pane is there", async () => {
    api.loginItem = new Error("The system cannot find the path specified. (os error 3)");
    await open("appearance");
    expect(box().disabled).toBe(true);
    expect(box().checked).toBe(false);
    expect(text()).toContain("The system cannot find the path specified. (os error 3)");
    expect(byLabel<HTMLInputElement>("Top of screen").checked).toBe(true);
    expect(text()).toContain("Dastyor 0.1.0");
  });

  it("shows off once the item is switched off outside the app and the pane is shown again", async () => {
    api.loginItem = true;
    await open("appearance");
    expect(box().checked).toBe(true);
    api.loginItem = false;
    await view.show("appearance");
    expect(box().checked).toBe(false);
  });

  it("saves no settings", async () => {
    await open("appearance");
    change(box(), true);
    await flush();
    change(box(), false);
    await flush();
    expect(api.loginItemSets).toEqual([true, false]);
    expect(api.saved).toEqual([]);
  });
});

describe("shortcuts", () => {
  const recorder = (action: string): HTMLButtonElement => {
    const found = root.querySelector<HTMLButtonElement>(`button[data-action=${action}]`);
    if (found === null) throw new Error(`no recorder for ${action}`);
    return found;
  };
  const press = (target: HTMLElement, code: string, mods: { meta?: boolean; ctrl?: boolean } = {}) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { code, metaKey: mods.meta === true, ctrlKey: mods.ctrl === true, bubbles: true }));
  const record = async (action: string, code: string, mods: { meta?: boolean; ctrl?: boolean } = {}) => {
    recorder(action).click();
    press(recorder(action), code, mods);
    await flush();
  };

  it("lists each action with its keys as this system writes them", async () => {
    await open("shortcuts");
    expect(recorder("toggle").textContent).toBe("⌥Space");
    expect(recorder("pause").textContent).toBe("⌘P");
  });

  it("separates the keys that work anywhere from the ones that work in the panel", async () => {
    await open("shortcuts");
    const headings = [...root.querySelectorAll("h3")].map((h) => h.textContent);
    expect(headings).toEqual(["Anywhere", "In the panel"]);
  });

  it("says Esc twice stops, and that it cannot be changed", async () => {
    await open("shortcuts");
    expect(text()).toContain("Stop: Esc Esc");
  });

  it("records the next keys pressed and saves them", async () => {
    await open("shortcuts");
    recorder("pause").click();
    expect(recorder("pause").textContent).toBe("Press keys…");
    press(recorder("pause"), "KeyK", { meta: true });
    await flush();
    expect(api.saved.at(-1)?.shortcuts).toEqual({ pause: "Cmd+K" });
    expect(recorder("pause").textContent).toBe("⌘K");
  });

  const typed = async (action: string, code: string, key: string, mods: KeyboardEventInit): Promise<string | undefined> => {
    recorder(action).click();
    recorder(action).dispatchEvent(new KeyboardEvent("keydown", { code, key, bubbles: true, ...mods }));
    await flush();
    return api.saved.at(-1)?.shortcuts[action];
  };

  it("records and shows the letter on the key where a US keyboard has another one there", async () => {
    api.os = "windows";
    await open("shortcuts");
    expect(await typed("pause", "KeyQ", "a", { ctrlKey: true })).toBe("Ctrl+letter:A");
    expect(recorder("pause").textContent).toBe("Ctrl+A");
  });

  it("refuses a letter that is taken, whatever its place", async () => {
    await open("shortcuts");
    expect(await typed("history", "KeyR", "p", { metaKey: true })).toBeUndefined();
    expect(root.querySelector("[role=alert]")?.textContent).toBe("⌘P is used by Pause or resume and History");
  });

  it.each([["allow", "Allow a confirmation"], ["skip", "Skip a confirmation"]])(
    "refuses a key on which %s was set by its place in an earlier version",
    async (action, label) => {
      api.os = "windows";
      api.settings.shortcuts = { [action]: "Ctrl+Q" };
      await open("shortcuts");
      expect(await typed("pause", "KeyQ", "a", { ctrlKey: true })).toBeUndefined();
      expect(root.querySelector("[role=alert]")?.textContent).toBe(`Ctrl+A is used by ${label}`);
      expect(await typed(action, "KeyQ", "a", { ctrlKey: true })).toBe("Ctrl+letter:A");
    },
  );

  it("refuses the key that opens the panel, which a Mac registers by its place", async () => {
    api.settings.shortcuts = { toggle: "Shift+Cmd+Q" };
    await open("shortcuts");
    expect(await typed("pause", "KeyQ", "A", { metaKey: true, shiftKey: true })).toBeUndefined();
    expect(root.querySelector("[role=alert]")?.textContent).toBe("⇧⌘A is used by Open or close");
  });

  it.each([
    ["Russian K", "KeyK", "л", { metaKey: true }, "Cmd+K"],
    ["Option and K", "KeyK", "˚", { metaKey: true, altKey: true }, "Alt+Cmd+K"],
    ["Option and Q on AZERTY", "KeyQ", "a", { metaKey: true, altKey: true }, "Alt+Cmd+Q"],
    ["the number pad's minus", "NumpadSubtract", "-", { metaKey: true }, "Cmd+NumpadSubtract"],
    ["a number key that types another character", "Digit6", "-", { metaKey: true }, "Cmd+6"],
  ])("records %s by its place", async (_, code, key, mods, stored) => {
    await open("shortcuts");
    expect(await typed("pause", code, key, mods)).toBe(stored);
  });

  it.each([["mac", "Shift+Cmd+Q"], ["windows", "Shift+Cmd+A"], ["linux", "Shift+Cmd+A"]] as const)(
    "records the open key as the system on %s registers it: by place on a Mac, by letter elsewhere",
    async (os, stored) => {
      api.os = os;
      await open("shortcuts");
      expect(await typed("toggle", "KeyQ", "A", { metaKey: true, shiftKey: true })).toBe(stored);
    },
  );

  /** A key goes to what has the focus. As in WebKit on a Mac, a click in jsdom gives a button none. */
  const typeKey = (code: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean } = {}): boolean =>
    (document.activeElement as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", { code, metaKey: mods.meta === true, ctrlKey: mods.ctrl === true, shiftKey: mods.shift === true, bubbles: true, cancelable: true }),
    );

  it("hears the keys typed after a click, and Esc", async () => {
    await open("shortcuts");
    recorder("pause").click();
    typeKey("Escape");
    expect(recorder("pause").textContent).toBe("⌘P");
    recorder("pause").click();
    typeKey("KeyK", { meta: true });
    await flush();
    expect(api.saved.map(({ shortcuts }) => shortcuts)).toEqual([{ pause: "Cmd+K" }]);
  });

  it("stops recording when another shortcut is clicked, which then gets the keys", async () => {
    await open("shortcuts");
    recorder("pause").click();
    recorder("history").click();
    expect([recorder("pause").textContent, recorder("history").textContent]).toEqual(["⌘P", "Press keys…"]);
    typeKey("KeyK", { meta: true });
    await flush();
    expect(api.saved.at(-1)?.shortcuts).toEqual({ history: "Cmd+K" });
  });

  it("changes nothing when it is left without a key, and does not listen when it is reached again", async () => {
    await open("shortcuts");
    recorder("pause").click();
    recorder("pause").blur();
    expect(recorder("pause").textContent).toBe("⌘P");
    recorder("pause").focus();
    typeKey("KeyK", { meta: true });
    await flush();
    expect(api.saved).toEqual([]);
  });

  // WebKit sends no click when the pressed button's text is replaced between the mouse going down, which takes the focus, and up.
  it("does not touch its text when it loses the focus while it waits for nothing", async () => {
    await open("shortcuts");
    const shown = recorder("pause").firstChild;
    recorder("pause").focus();
    recorder("pause").blur();
    expect(recorder("pause").firstChild).toBe(shown);
    recorder("pause").click();
    typeKey("Escape");
    const restored = recorder("pause").firstChild;
    recorder("pause").blur();
    expect(recorder("pause").firstChild).toBe(restored);
  });

  it.each([false, true])("leaves on Tab and records nothing (Shift: %s)", async (shift) => {
    await open("shortcuts");
    recorder("pause").click();
    expect(typeKey("Tab", { shift })).toBe(true); // not prevented, so the browser moves the focus on
    await flush();
    expect([api.saved, recorder("pause").textContent]).toEqual([[], "⌘P"]);
  });

  it("still records Tab with Ctrl", async () => {
    await open("shortcuts");
    recorder("pause").click();
    expect(typeKey("Tab", { ctrl: true })).toBe(false);
    await flush();
    expect(api.saved.at(-1)?.shortcuts).toEqual({ pause: "Ctrl+Tab" });
  });

  it("waits while only a modifier is down", async () => {
    await open("shortcuts");
    await record("pause", "MetaLeft", { meta: true });
    expect(api.saved).toEqual([]);
    expect(recorder("pause").textContent).toBe("Press keys…");
  });

  it("cancels on Esc and keeps the keys it had", async () => {
    await open("shortcuts");
    await record("pause", "Escape");
    expect(api.saved).toEqual([]);
    expect(recorder("pause").textContent).toBe("⌘P");
  });

  it("shows why a change was refused", async () => {
    await open("shortcuts");
    await record("history", "KeyP", { meta: true });
    expect(root.querySelector("[role=alert]")?.textContent).toBe("⌘P is used by Pause or resume and History");
    expect(api.saved).toEqual([]);
    expect(recorder("history").textContent).toBe("⌘Y");
  });

  it("refuses an open shortcut without a modifier, which would take that key from every app", async () => {
    await open("shortcuts");
    await record("toggle", "KeyK");
    expect(root.querySelector("[role=alert]")?.textContent).toBe("The open shortcut needs Ctrl, ⌥, ⇧ or ⌘ with the key.");
    expect(api.saved).toEqual([]);
  });

  it("ignores keys pressed before the shortcut is clicked", async () => {
    await open("shortcuts");
    press(recorder("pause"), "KeyK", { meta: true });
    await flush();
    expect(api.saved).toEqual([]);
  });

  it("stops recording once a shortcut is cancelled", async () => {
    await open("shortcuts");
    await record("pause", "Escape");
    press(recorder("pause"), "KeyK", { meta: true });
    await flush();
    expect(api.saved).toEqual([]);
  });

  it("lets a panel shortcut be a single key, since it works only in the panel", async () => {
    await open("shortcuts");
    await record("pause", "KeyK");
    expect(api.saved.at(-1)?.shortcuts).toEqual({ pause: "K" });
  });

  it("puts a changed shortcut back to its default", async () => {
    api.settings.shortcuts = { pause: "Cmd+K" };
    await open("shortcuts");
    button("Reset").click();
    await flush();
    expect(api.saved.at(-1)?.shortcuts).toEqual({});
    expect(recorder("pause").textContent).toBe("⌘P");
  });

  it("offers Reset only for a changed shortcut", async () => {
    await open("shortcuts");
    expect([...root.querySelectorAll("button")].some((b) => b.textContent === "Reset")).toBe(false);
  });

  it("shows shortcuts on the overlay's buttons until switched off", async () => {
    await open("shortcuts");
    const box = byLabel<HTMLInputElement>("Show shortcuts on buttons");
    expect(box.checked).toBe(true);
    change(box, false);
    await flush();
    expect(api.saved.at(-1)?.showShortcutHints).toBe(false);
  });

  it("frees a key for another shortcut once the action that had it is moved", async () => {
    await open("shortcuts");
    await record("pause", "KeyY", { meta: true });
    expect(root.querySelector("[role=alert]")?.textContent).toBe("⌘Y is used by Pause or resume and History");
    expect(api.saved).toEqual([]);
    await record("history", "KeyJ", { meta: true });
    await record("pause", "KeyY", { meta: true });
    expect(root.querySelector("[role=alert]")).toBeNull();
    expect(api.saved.at(-1)?.shortcuts).toEqual({ history: "Cmd+J", pause: "Cmd+Y" });
  });
});

describe("privacy and safety", () => {
  it("asks before risky steps by default", async () => {
    await open("privacy");
    expect(byLabel<HTMLInputElement>("Ask before sending, deleting or paying").checked).toBe(true);
  });

  it("asks before every step only when chosen", async () => {
    await open("privacy");
    const every = byLabel<HTMLInputElement>("Ask before every click or keystroke");
    expect(every.checked).toBe(false);
    change(every, true);
    await flush();
    expect(api.saved.at(-1)).toMatchObject({ confirmAll: true });
  });

  it("pauses for your own mouse and keyboard unless turned off", async () => {
    await open("privacy");
    const pause = byLabel<HTMLInputElement>("Pause when I use the mouse or keyboard");
    expect(pause.closest("label")?.textContent).toContain("Act mode only");
    expect(pause.checked).toBe(true);
    change(pause, false);
    await flush();
    expect(api.saved.at(-1)).toMatchObject({ pauseOnInput: false });
  });

  it("has no background switch: Background is a mode in the overlay", async () => {
    await open("privacy");
    expect(() => byLabel("Work in the background")).toThrow();
    expect(root.textContent).not.toContain("Work in the background");
  });

  it("says that spotting risky steps is best effort", async () => {
    await open("privacy");
    expect(root.textContent).toContain("best effort");
  });

  it("lets Claude in unless switched off, since nothing else starts a task", async () => {
    await open("privacy");
    const claude = byLabel<HTMLInputElement>("Let Claude use this Mac (MCP)");
    expect(claude.checked).toBe(true);
    expect(claude.closest("label")?.textContent).toContain("only while this is on");
  });

  it("saves each switch at once", async () => {
    await open("privacy");
    change(byLabel("Private mode"), true);
    await flush();
    change(byLabel("Let Claude use this Mac (MCP)"), false);
    await flush();
    expect(api.saved.at(-1)).toMatchObject({ privateMode: true, mcpEnabled: false });
  });
});

describe("private mode", () => {
  const shared = () => byLabel<HTMLSelectElement>("Shared app");
  const options = () => [...shared().options].map((option) => option.value);

  it("says what it shares and that it keeps History off", async () => {
    await open("privacy");
    expect(text()).toContain("only the app you pick");
    expect(text()).toContain("Turning this on, or picking another app, ends a task that runs.");
    expect(text()).toContain("Nothing is written to History");
  });

  it("asks for the shared app only while it is on", async () => {
    await open("privacy");
    expect(() => shared()).toThrow();
    change(byLabel("Private mode"), true);
    await flush();
    await flush();
    expect(options()).toEqual(["", "Mail", "Notes"]);
  });

  it("saves the app picked from the running apps", async () => {
    api.settings.privateMode = true;
    await open("privacy");
    const select = shared();
    select.value = "Notes";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(api.saved.at(-1)).toMatchObject({ privateMode: true, privateApp: "Notes" });
  });

  it("keeps an app picked earlier on the list when it is not running now", async () => {
    api.settings = { ...api.settings, privateMode: true, privateApp: "Numbers" };
    await open("privacy");
    expect(options()).toEqual(["", "Numbers", "Mail", "Notes"]);
    expect(shared().value).toBe("Numbers");
  });

  it("says when the running apps cannot be listed", async () => {
    api.settings.privateMode = true;
    api.appsError = new Error("Couldn't list the running apps.");
    await open("privacy");
    expect(root.querySelector("[role=alert]")?.textContent).toBe("Couldn't list the running apps.");
  });

  it("shows a failure that is only text as it is", async () => {
    api.settings.privateMode = true;
    api.appsError = "The helper is not set up";
    await open("privacy");
    expect(root.querySelector("[role=alert]")?.textContent).toBe("The helper is not set up");
  });

  it("forgets the shared app when the empty choice is picked", async () => {
    api.settings = { ...api.settings, privateMode: true, privateApp: "Mail" };
    await open("privacy");
    const select = shared();
    select.value = "";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(api.saved.at(-1)).toMatchObject({ privateMode: true, privateApp: null });
  });

  it("stays as it was when turning it on cannot be saved", async () => {
    await open("privacy");
    api.rejectWith = "disk full";
    change(byLabel("Private mode"), true);
    await flush();
    await flush();
    expect(() => shared()).toThrow();
    expect(root.querySelector("[role=alert]")?.textContent).toBe("disk full");
  });
});

describe("history", () => {
  it("says when there is nothing yet", async () => {
    await open("history");
    expect(text()).toContain("No tasks yet");
  });

  it("lists what was asked and how it ended", async () => {
    api.entries = [
      { atMs: 1, request: "Export this report", mode: "act", outcome: "done", summary: "Saved it", steps: 4 },
    ];
    await open("history");
    const row = root.querySelector("[data-part=history] li")?.textContent ?? "";
    expect(row).toContain("Export this report");
    expect(row).toContain("Saved it");
  });

  it("says how a task ended that left no words", async () => {
    api.entries = [{ atMs: 1, request: "Export this report", mode: "act", outcome: "stopped", summary: "", steps: 4 }];
    await open("history");
    expect(root.querySelector("[data-part=history] .summary")?.textContent).toBe("Stopped");
  });

  it("shows the step count and how long each task took, and old entries without a duration still list", async () => {
    api.entries = [
      { atMs: 2, request: "Export this report", mode: "act", outcome: "done", summary: "Saved it", steps: 4, durationMs: 12_000 },
      { atMs: 1, request: "An older task", mode: "act", outcome: "done", summary: "Done", steps: 1 },
    ];
    await open("history");
    const metas = [...root.querySelectorAll("[data-part=history] .meta")].map((node) => node.textContent);
    expect(metas).toEqual(["4 steps · 12s", "1 step"]);
  });

  it("clears the list", async () => {
    api.entries = [{ atMs: 1, request: "x", mode: "act", outcome: "done", summary: "", steps: 0 }];
    await open("history");
    button("Clear history").click();
    await flush();
    expect(text()).toContain("No tasks yet");
  });
});

describe("a change that is refused or still being saved", () => {
  const beside = (control: HTMLElement): string | null => {
    const next = control.closest(".field-row, section, form")?.nextElementSibling;
    return next?.getAttribute("role") === "alert" ? next.textContent : null;
  };
  const shownIn = <T extends string>(name: string): T | undefined =>
    root.querySelector<HTMLInputElement>(`input[name=${name}]:checked`)?.value as T | undefined;
  /** Saves wait here, in order, until the test answers each one: an error text refuses it. */
  const holdSaves = (): ((refusal?: string) => Promise<void>) => {
    const save = api.save.bind(api);
    const waiting: ((refusal?: string) => void)[] = [];
    api.save = (next) =>
      new Promise((resolve, reject) => {
        const sent = structuredClone(next);
        waiting.push((refusal) => (refusal === undefined ? resolve(save(sent)) : reject(new Error(refusal))));
      });
    return async (refusal) => {
      waiting.shift()?.(refusal);
      await flush();
    };
  };

  it.each([
    ["privacy", "Ask before every click", "confirmAll"],
    ["privacy", "Private mode", "privateMode"],
    ["privacy", "Keep history", "keepHistory"],
    ["privacy", "Pause when I use", "pauseOnInput"],
    ["privacy", "Let Claude use this Mac", "mcpEnabled"],
    ["shortcuts", "Show shortcuts on buttons", "showShortcutHints"],
  ] as const)("in %s puts “%s” back and says why under it", async (pane, label, key) => {
    await open(pane);
    api.rejectWith = "No space left on device (os error 28)";
    const input = byLabel<HTMLInputElement>(label);
    change(input, !DEFAULTS[key]);
    await flush();
    expect(input.checked).toBe(DEFAULTS[key]);
    expect(beside(input)).toBe("No space left on device (os error 28)");
    api.rejectWith = null;
    change(input, !DEFAULTS[key]);
    await flush();
    expect(input.checked).toBe(!DEFAULTS[key]);
    expect(api.settings[key]).toBe(!DEFAULTS[key]);
    expect(root.querySelector("[role=alert]")).toBeNull();
  });

  it.each([["appearance", "popover"], ["defaultView", "panel"]] as const)("puts the %s choice back and says why under it", async (name, picked) => {
    await open("appearance");
    api.rejectWith = "disk full";
    const input = root.querySelector<HTMLInputElement>(`input[name=${name}][value=${picked}]`) as HTMLInputElement;
    change(input, true);
    await flush();
    expect(shownIn(name)).toBe(DEFAULTS[name]);
    expect(beside(input)).toBe("disk full");
  });

  it("puts the shared app and the language back and says why under them", async () => {
    api.settings = { ...api.settings, privateMode: true, privateApp: "Mail" };
    await open("privacy");
    api.rejectWith = "disk full";
    const app = byLabel<HTMLSelectElement>("Shared app");
    change(app as unknown as HTMLInputElement, "Notes");
    await flush();
    expect([app.value, beside(app)]).toEqual(["Mail", "disk full"]);
    await view.show("appearance");
    const language = byLabel<HTMLSelectElement>("Language");
    change(language as unknown as HTMLInputElement, "uz");
    await flush();
    expect([language.value, language.disabled]).toEqual(["en", false]);
    expect(root.querySelector("[role=alert]")?.textContent).toBe("disk full");
  });

  it("says under Start at login why the system refused it", async () => {
    api.loginItemRefusal = "Access is denied. (os error 5)";
    await open("appearance");
    change(byLabel("Start at login"), true);
    await flush();
    expect(root.querySelector("[data-part=start-at-login]")?.nextElementSibling?.textContent).toBe("Access is denied. (os error 5)");
  });

  it("brings the reason into view", async () => {
    const seen: (string | null)[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.textContent);
    };
    await open("privacy");
    api.rejectWith = "disk full";
    change(byLabel("Private mode"), true);
    await flush();
    expect(seen).toEqual(["disk full"]);
  });

  it("keeps both of two changes made before the first is saved, and never shows either as undone", async () => {
    await open("privacy");
    const answer = holdSaves();
    const [every, history] = [byLabel<HTMLInputElement>("Ask before every click"), byLabel<HTMLInputElement>("Keep history")];
    change(every, true);
    change(history, false);
    await flush();
    await answer();
    expect([every.checked, history.checked]).toEqual([true, false]);
    await answer();
    expect(api.settings).toEqual({ ...DEFAULTS, confirmAll: true, keepHistory: false });
    expect([every.checked, history.checked]).toEqual([true, false]);
  });

  it("puts only the refused one of two changes back, and its reason stays", async () => {
    await open("privacy");
    const answer = holdSaves();
    const [every, history] = [byLabel<HTMLInputElement>("Ask before every click"), byLabel<HTMLInputElement>("Keep history")];
    change(every, true);
    change(history, false);
    await flush();
    await answer("disk full");
    await answer();
    expect(api.settings).toEqual({ ...DEFAULTS, keepHistory: false });
    expect([every.checked, history.checked]).toEqual([false, false]);
    expect(beside(every)).toBe("disk full");
  });

  it("ends on the last click when a switch is clicked twice", async () => {
    await open("privacy");
    const answer = holdSaves();
    const every = byLabel<HTMLInputElement>("Ask before every click");
    change(every, true);
    change(every, false);
    await flush();
    await answer();
    await answer();
    expect([every.checked, api.settings.confirmAll]).toEqual([false, false]);
  });

  it("keeps two shortcuts recorded before the first is saved", async () => {
    await open("shortcuts");
    const answer = holdSaves();
    press("pause", "KeyJ");
    press("skip", "KeyL");
    await flush();
    await answer();
    await answer();
    expect(api.settings.shortcuts).toEqual({ pause: "Cmd+J", skip: "Cmd+L" });
  });

  it("says on the page now open that a change made on another one was refused", async () => {
    await open("privacy");
    const answer = holdSaves();
    change(byLabel("Private mode"), true);
    await view.show("history");
    await answer("disk full");
    expect(root.querySelector("h1")?.textContent).toBe("History");
    expect(root.querySelector("[role=alert]")?.textContent).toBe("Your last change was not saved: disk full");
  });

  it("puts a switch back while the page picked after it is still loading", async () => {
    await open("privacy");
    const answer = holdSaves();
    const on = byLabel<HTMLInputElement>("Private mode");
    change(on, true);
    api.history = () => new Promise(() => {});
    void view.show("history");
    await flush();
    await answer("disk full");
    expect([on.isConnected, on.checked, beside(on)]).toEqual([true, false, "disk full"]);
  });

  it("stops asking for the running apps once its page is gone", async () => {
    await open("privacy");
    await view.show("history");
    let asked = 0;
    api.runningApps = async () => ((asked += 1), []);
    view.update({ ...api.settings, privateMode: true });
    expect(asked).toBe(0);
  });

  const press = (action: string, code: string, modifiers: KeyboardEventInit = { metaKey: true }): HTMLElement => {
    const recorder = root.querySelector<HTMLElement>(`[data-action="${action}"]`) as HTMLElement;
    recorder.click();
    recorder.dispatchEvent(new KeyboardEvent("keydown", { code, key: code.slice(-1).toLowerCase(), bubbles: true, cancelable: true, ...modifiers }));
    return recorder;
  };
  const alerts = (): (string | null)[] =>
    [...root.querySelectorAll("[role=alert]")].map((said) => said.textContent).filter((said) => said !== "");

  it.each([
    ["another action's keys", "KeyP", { metaKey: true }, "⌘P is used by Open or close and Pause or resume"],
    ["no modifier", "KeyK", {}, "The open shortcut needs Ctrl, ⌥, ⇧ or ⌘ with the key."],
  ])("says under a shortcut why it was refused: %s", async (_why, code, modifiers, reason) => {
    await open("shortcuts");
    const recorder = press("toggle", code, modifiers);
    expect(beside(recorder)).toBe(reason);
    press("toggle", "KeyJ");
    await flush();
    expect(alerts()).toEqual([]);
  });

  it("still says why a switch was refused once the page that was loading is there", async () => {
    await open("privacy");
    const answer = holdSaves();
    change(byLabel("Private mode"), true);
    let load: () => void = () => {};
    api.bindings = () => new Promise((resolve) => (load = () => resolve(defaultBindings("mac"))));
    const loaded = view.show("shortcuts");
    await flush();
    await answer("disk full");
    expect(alerts()).toEqual(["disk full"]);
    load();
    await loaded;
    expect(root.querySelector("h1")?.textContent).toBe("Shortcuts");
    expect(alerts()).toEqual(["Your last change was not saved: disk full"]);
    change(byLabel("Show shortcuts on buttons"), false);
    expect(alerts()).toEqual([]);
  });

  it("says why a change was refused once on each page, when a page asked for before the last one is read first", async () => {
    await open("privacy");
    let refuse: () => void = () => {};
    const answers: (() => void)[] = [];
    api.save = () => new Promise((_, reject) => (refuse = () => reject(new Error("disk full"))));
    api.history = () => new Promise((done) => answers.push(() => done([])));
    api.bindings = () => new Promise((done) => answers.push(() => done(defaultBindings("mac"))));
    byLabel("Private mode").click();
    await flush();
    const loads = [view.show("history"), view.show("shortcuts")];
    refuse();
    await flush();
    const said: (string | null | undefined)[][] = [];
    for (const answer of answers) {
      answer();
      await flush();
      said.push([root.querySelector("h1")?.textContent, ...alerts()]);
    }
    await Promise.all(loads);
    expect(said).toEqual([["Privacy and safety", "disk full"], ["Shortcuts", "Your last change was not saved: disk full"]]);
  });

  it("does not say a reason again on the next page once it was said on its own", async () => {
    await open("privacy");
    api.rejectWith = "disk full";
    change(byLabel("Private mode"), true);
    await flush();
    expect(alerts()).toEqual(["disk full"]);
    await view.show("history");
    expect(alerts()).toEqual([]);
  });

  it("shows what another window saved", async () => {
    await open("privacy");
    view.update({ ...api.settings, confirmAll: true, privateMode: true, privateApp: "Mail" });
    await flush();
    expect(byLabel<HTMLInputElement>("Ask before every click").checked).toBe(true);
    expect(byLabel<HTMLInputElement>("Private mode").checked).toBe(true);
    expect(byLabel<HTMLSelectElement>("Shared app").value).toBe("Mail");
    view.update({ ...api.settings, privateMode: false });
    expect(() => byLabel("Shared app")).toThrow();
  });

  it("does not undo a click that waits when another window saves", async () => {
    await open("privacy");
    const answer = holdSaves();
    const every = byLabel<HTMLInputElement>("Ask before every click");
    change(every, true);
    view.update({ ...api.settings, keepHistory: false });
    expect(every.checked).toBe(true);
    await flush();
    await answer();
    expect(api.settings).toMatchObject({ confirmAll: true, keepHistory: false });
  });
});

describe("the language of the window", () => {
  const pick = () => root.querySelector<HTMLSelectElement>("nav select[name=uiLanguage]")!;
  const choose = async (language: string): Promise<void> => {
    pick().value = language;
    pick().dispatchEvent(new Event("change"));
    await flush();
  };

  it("offers each language by its own name", async () => {
    await open("appearance");
    expect([...pick().options].map((option) => option.textContent)).toEqual(["O'zbekcha", "English"]);
  });

  it("is Uzbek unless English was picked, on every page", async () => {
    api.settings.uiLanguage = "uz";
    await open("appearance");
    expect([pick().value, root.lang]).toEqual(["uz", "uz"]);
    const headings: (string | null | undefined)[] = [];
    for (const pane of ["appearance", "shortcuts", "privacy", "history"]) {
      await view.show(pane);
      headings.push(root.querySelector("h1")?.textContent);
    }
    expect(headings).toEqual(["Ko'rinish", "Tezkor klavishlar", "Maxfiylik va xavfsizlik", "Tarix"]);
    expect(text()).toContain("Hali ish bo'lmagan.");
    await view.show("appearance");
    expect(root.querySelector("[data-part=about]")?.textContent).toContain("openSkydive (ThinkFlowLab) va openJiuwen computer-use asosida, Apache-2.0");
  });

  it("is Uzbek for a stored value it does not know", async () => {
    api.settings.uiLanguage = "zh-CN" as never;
    await open("privacy");
    expect([pick().value, root.querySelector("h1")?.textContent]).toEqual(["uz", "Maxfiylik va xavfsizlik"]);
  });

  it("switches at once, stays on the page, and keeps the choice", async () => {
    await open("privacy");
    await choose("uz");
    expect(api.saved.at(-1)).toEqual({ ...DEFAULTS, uiLanguage: "uz" });
    expect(root.querySelector("h1")?.textContent).toBe("Maxfiylik va xavfsizlik");
    await choose("en");
    expect(root.querySelector("h1")?.textContent).toBe("Privacy and safety");
  });

  it("stays as it was when it cannot be saved", async () => {
    await open("appearance");
    api.rejectWith = "Could not save";
    await choose("uz");
    expect([pick().value, root.querySelector("h1")?.textContent]).toEqual(["en", "Appearance"]);
    expect(text()).toContain("Could not save");
  });

  it("follows a change from another window", async () => {
    await open("privacy");
    view.update({ ...api.settings, uiLanguage: "uz" });
    await flush();
    expect([pick().value, root.querySelector("h1")?.textContent]).toEqual(["uz", "Maxfiylik va xavfsizlik"]);
  });

  it("shows the setup check in Uzbek, but what the core found as it came", async () => {
    api.settings.uiLanguage = "uz";
    api.setupRows = [{ name: "agent_runtime", status: "missing", text: "The helper ended with code 1.", fix: null }];
    await open("privacy");
    button("Tekshirish").click();
    await flush();
    expect([...root.querySelectorAll("[data-row] p")].map((line) => line.textContent)).toEqual([
      "Tuzatish kerak · Dastyor'ning yordamchi dasturi", "The helper ended with code 1.", "Dastyor'ni qaytadan o'rnating.",
    ]);
  });
});
