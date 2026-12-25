import { beforeEach, describe, expect, it, vi } from "vitest";
import { initialState, reduce, type OverlayInput, type OverlayState, type Preferences } from "../src/core/overlayState";
import { defaultBindings, keyLabels, NO_KEY_LABELS, type KeyLabels } from "../src/core/shortcuts";
import { routeKey, routeShortcut } from "../src/core/shortcutRouter";
import type { HistoryItem } from "../src/settings/api";
import { createView, LOOK_AGAIN_MS, PAGE_SEEING, SEEN_AFTER_MS, type Intent, type Seeing } from "../src/ui/view";

let root: HTMLElement;
let intents: Intent[];
let show: (state: OverlayState) => void;

new Date(0).toLocaleString(); // The first call loads the locale's data: on a slow runner that is longer than a test may take.

const state = (inputs: OverlayInput[]): OverlayState => inputs.reduce(reduce, initialState({ uiLocale: "en" }));
const started: OverlayInput[] = [{ type: "ui/drive", task: "t1", text: "Export this report", at: 0, asked: "act" }];
const text = (selector: string): string => root.querySelector(selector)?.textContent?.trim() ?? "";
const noHistory = async (): Promise<HistoryItem[]> => [];
const button = (name: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
  );
  if (found === undefined) throw new Error(`no button named ${name}`);
  return found;
};

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById("root") as HTMLElement;
  intents = [];
  show = createView(root, (intent) => intents.push(intent), () => NO_KEY_LABELS, noHistory);
});

describe("idle", () => {
  it("draws nothing but marks the phase", () => {
    show(initialState());
    expect(root.dataset["phase"]).toBe("idle");
    expect(root.querySelector("[data-part]")).toBeNull();
  });
});

describe("the mode of the task that runs", () => {
  it("is named in the panel in place of the row of modes, which is the person's own again once the task is over", () => {
    const row = (): HTMLElement => root.querySelector<HTMLElement>("[aria-label=Mode]")!;
    const runMode = (): HTMLElement => root.querySelector<HTMLElement>("[data-part=run-mode]")!;
    const planned = state([{ type: "ui/drive", task: "t1", text: "Export the ledger", at: 0, asked: "dry" }, { type: "ui/open" }]);
    show(planned);
    expect([row().closest("[hidden]") !== null, runMode().hidden, runMode().textContent]).toEqual([true, false, "Dry run"]);
    show(reduce(planned, { type: "done", task: "t1", summary: "ok", steps: 0 }));
    expect([row().closest("[hidden]"), runMode().hidden, button("Act").getAttribute("aria-pressed")]).toEqual([null, true, "true"]);
  });
});

describe("the panel while nothing runs", () => {
  const open: OverlayInput = { type: "ui/open" };
  const part = (name: string): HTMLElement => root.querySelector<HTMLElement>(`[data-part=${name}]`)!;
  const ready = (preferences: Preferences = {}): OverlayState => reduce(initialState({ uiLocale: "en", ...preferences }), open);

  it("says that nothing can start while Claude is switched off", () => {
    show(ready({ claudeAllowed: false }));
    expect(text(".ready-title")).toBe("Claude is switched off");
    expect(text(".ready-how")).toContain("Privacy and safety");
  });

  it("says that it is ready and that Claude is to be asked, and what Claude sees", () => {
    show(ready());
    expect(part("ready").hidden).toBe(false);
    expect(text(".ready-title")).toBe("Dastyor is ready");
    expect(text(".ready-how")).toContain("Ask Claude to do something on this Mac.");
    expect(text("[data-part=ready-sees]")).toBe("Claude sees the windows it works in and the text in them.");
  });

  it("takes no request itself: there is nothing to type in, and no button starts a task", () => {
    show(ready());
    expect(root.querySelector("textarea, input, [contenteditable]")).toBeNull();
    for (const each of root.querySelectorAll("button")) each.click();
    expect(new Set(intents.map(({ type }) => type))).toEqual(new Set(["setMode", "toggleDrawer", "openPane", "close", "openWelcome"]));
  });

  it("makes way for the history, and has no status row or task above it", () => {
    show(ready());
    expect([root.querySelector(".panel-head"), part("now"), part("ask-foot")].every((node) => node?.hasAttribute("hidden"))).toBe(true);
    show(reduce(ready(), { type: "ui/toggleDrawer", drawer: "history" }));
    expect([part("ready").hidden, part("history-drawer").hidden]).toEqual([true, false]);
  });

  it("is gone while a task runs and after it", () => {
    show(state([...started, open]));
    expect(part("ready").hidden).toBe(true);
    show(state([...started, open, { type: "done", task: "t1", summary: "Saved", steps: 1 }]));
    expect(part("ready").hidden).toBe(true);
  });

  it("closes on Escape", () => {
    show(ready());
    part("panel").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(intents).toEqual([{ type: "close" }]);
  });

  it("takes the keyboard itself, so that Enter presses no button nobody chose", () => {
    show(ready());
    expect(document.activeElement).toBe(part("panel"));
  });

  it("marks the current mode and offers the others", () => {
    show(ready());
    expect(button("Act").getAttribute("aria-pressed")).toBe("true");
    button("Guide").click();
    button("Background").click();
    expect(intents).toEqual([{ type: "setMode", mode: "guide" }, { type: "setMode", mode: "background" }]);
  });

  it("offers the modes in order: Act, Background, Dry run, Guide", () => {
    show(ready());
    const modes = root.querySelectorAll("[aria-label=Mode] button");
    expect([...modes].map((b) => b.firstChild?.textContent?.trim())).toEqual(["Act", "Background", "Dry run", "Guide"]);
  });

  it.each([
    ["act", "Claude clicks and types for you, with the app in front."],
    ["background", "Claude clicks and types for you, without bringing the app to the front."],
    ["dry", "Claude plans every step and shows them, but touches nothing."],
    ["guide", "Claude points at where to click, and you do the clicking."],
  ] as const)("explains %s mode on its button", (mode, hint) => {
    show(ready({ mode }));
    expect(root.querySelector<HTMLElement>(".segment[aria-pressed=true]")?.title).toContain(hint);
  });

  it("keeps the whole explanation of Background on hover", () => {
    show(ready());
    expect(button("Background").title).toContain("Your mouse and keyboard pause it only during a step that takes them over.");
  });

  it.each<[Preferences, string]>([
    [{ mode: "act" }, "Stop: press Esc twice · Pause: move the mouse or type"],
    [{ mode: "background" }, "Stop: press Esc twice · Your mouse and keyboard pause only a step that uses them"],
    [{ mode: "dry" }, "Stop: press Esc twice"],
    [{ mode: "guide" }, "Stop: press Esc twice"],
    [{ mode: "act", pauseOnInput: false }, "Stop: press Esc twice"],
  ])("says how to stop, and to pause where the mouse does that, with %o", (preferences, tips) => {
    show(ready(preferences));
    expect(text("[data-part=ready-tips]")).toBe(tips);
  });

  it("says that nothing is clicked when it was started with --demo", () => {
    show(ready());
    expect(part("demo-banner").hidden).toBe(true);
    show(ready({ demoForced: true, setupGaps: { accessibility: true, screen: true } }));
    expect(part("demo-banner").hidden).toBe(false);
    expect(part("demo-banner").textContent).toBe("Demo mode (--demo): nothing is clicked or typed. Start Dastyor without --demo to work for real.");
    expect(part("setup-banner").hidden).toBe(true);
  });

  it("names the missing permissions, and opens the window that gives them", () => {
    show(ready());
    expect(part("setup-banner").hidden).toBe(true);
    show(ready({ setupGaps: { accessibility: true, screen: true } }));
    expect(part("setup-banner").textContent).toContain("Missing macOS permission: Accessibility and Screen Recording.");
    show(ready({ setupGaps: { accessibility: false, screen: true } }));
    expect(part("setup-banner").textContent).toContain("Missing macOS permission: Screen Recording.");
    expect(part("setup-banner").hidden).toBe(false);
    button("Finish permissions").click();
    expect(intents).toEqual([{ type: "openWelcome" }]);
    show(reduce(reduce(ready({ setupGaps: { accessibility: false, screen: true } }), started[0]!), open));
    expect(part("setup-banner").hidden).toBe(true);
  });

  it("says when a choice was not saved", () => {
    show(ready());
    expect(part("note").hidden).toBe(true);
    show(reduce(ready(), { type: "ui/unsaved", reason: "the disk is full" }));
    expect([part("note").hidden, part("note").textContent]).toEqual([false, "Your choice was not saved: the disk is full"]);
  });
});

describe("running", () => {
  it("shows what it was asked while it thinks, with a way to stop", () => {
    show(state(started));
    expect(text("[data-part=title]")).toBe("Thinking: Export this report");
    button("Stop").click();
    expect(intents).toEqual([{ type: "stop" }]);
  });

  it("shows the step, and leaves its number and the time to the panel", () => {
    show(
      state([
        ...started,
        { type: "step", task: "t1", n: 2, title: "Clicking Export", dry: false },
        { type: "ui/tick", at: 3_000 },
      ]),
    );
    expect(text("[data-part=title]")).toBe("Clicking Export");
    expect(root.querySelector("[data-part=meta]")).toBeNull();
  });

  describe("Pause", () => {
    const names = (): string[] => [...root.querySelectorAll("button")].filter((b) => b.closest("[hidden]") === null).map((b) => b.getAttribute("aria-label") ?? b.firstChild?.textContent ?? "");
    const working = (more: Partial<OverlayState> = {}): OverlayState =>
      ({ ...state([...started, { type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false }]), ...more });

    it("is not there in Act, where your mouse pauses the task before you reach it", () => {
      for (const view of ["pill", "panel"] as const) {
        show(working({ view }));
        expect(names()).not.toContain("Pause");
        expect(names()).toContain("Stop");
      }
    });

    it.each<[string, Partial<OverlayState>]>([
      ["Background", { runsIn: "background" }],
      ["Dry run", { runsIn: "dry" }],
      ["Guide", { runsIn: "guide" }],
      ["Act that your mouse does not pause", { inputPauses: false }],
      ["the demo, which has no hands to pause for", { demoForced: true }],
    ])("is there in %s", (_, more) => {
      for (const view of ["pill", "panel"] as const) {
        show(working({ ...more, view }));
        button("Pause").click();
        expect(intents.pop()).toEqual({ type: "pause" });
      }
    });

    it("keeps its place, greyed out, while the task is paused", () => {
      show(reduce(working({ runsIn: "background" }), { type: "paused", task: "t1", reason: "Paused", resumable: true }));
      expect(names()).toEqual(["Resume", "Show steps", "Pause", "Stop"]);
      expect(button("Pause").disabled).toBe(true);
    });
  });

  it("tags a dry-run step", () => {
    show(state([...started, { type: "step", task: "t1", n: 1, title: "Would click Export", dry: true }]));
    expect(text("[data-part=tag]")).toBe("Dry run");
  });

  it("has no dry-run tag on a real step", () => {
    show(state([...started, { type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false }]));
    expect(root.querySelector("[data-part=tag]")).toBeNull();
  });

  it("shows a title as text, never as markup", () => {
    show(state([...started, { type: "step", task: "t1", n: 1, title: "<img src=x onerror=alert(1)>", dry: false }]));
    expect(root.querySelector("img")).toBeNull();
    expect(text("[data-part=title]")).toBe("<img src=x onerror=alert(1)>");
  });

  it("never lists the steps in the pill", () => {
    show(state([...started, { type: "step", task: "t1", n: 1, title: "Reading the window", dry: false }]));
    expect(root.querySelector("[data-part=steps]")).toBeNull();
  });

  it("opens the panel from its Show steps button", () => {
    show(state([...started, { type: "step", task: "t1", n: 1, title: "Reading the window", dry: false }]));
    button("Show steps").click();
    expect(intents).toEqual([{ type: "open" }]);
  });

  it("keeps the full title for hovering when it is cut short", () => {
    const long = "Opening the Export dialog in the Ledger app, then choosing PDF and the Q3 range";
    show(state([...started, { type: "step", task: "t1", n: 1, title: long, dry: false }]));
    expect(root.querySelector("[data-part=title]")?.getAttribute("title")).toBe(long);
  });
});

describe("a steady pill, so it does not flicker", () => {
  const step = (n: number, title: string): OverlayInput => ({ type: "step", task: "t1", n, title, dry: false });

  it("keeps the same pill while the clock ticks", () => {
    show(state([...started, step(1, "Reading the window")]));
    const pill = root.querySelector("[data-part=pill]");
    const title = root.querySelector("[data-part=title]");
    show(state([...started, step(1, "Reading the window"), { type: "ui/tick", at: 1_000 }]));
    expect(root.querySelector("[data-part=pill]")).toBe(pill);
    expect(root.querySelector("[data-part=title]")).toBe(title);
  });

  it("keeps the same pill from thinking to working to done", () => {
    show(state(started));
    const pill = root.querySelector("[data-part=pill]");
    show(state([...started, step(1, "Reading the window")]));
    expect(root.querySelector("[data-part=pill]")).toBe(pill);
    show(state([...started, step(1, "Reading the window"), { type: "done", task: "t1", summary: "Saved", steps: 1 }]));
    expect(root.querySelector("[data-part=pill]")).toBe(pill);
  });

  it("changes nothing when the clock ticks", () => {
    show(state([...started, step(1, "Reading the window")]));
    const watcher = new MutationObserver(() => {});
    watcher.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    show(state([...started, step(1, "Reading the window"), { type: "ui/tick", at: 1_000 }]));
    expect(watcher.takeRecords()).toEqual([]);
    watcher.disconnect();
  });

  it("shows the first line of a long answer in the pill", () => {
    show(state([...started, { type: "done", task: "t1", summary: "Saved the report.\nIt is on the Desktop.", steps: 1 }]));
    expect(text("[data-part=title]")).toBe("Saved the report.");
  });
});

describe("the panel", () => {
  const step = (n: number, title: string): OverlayInput => ({ type: "step", task: "t1", n, title, dry: false });
  const opened = (inputs: OverlayInput[]): OverlayState => state([...inputs, { type: "ui/open" }]);
  const rows = (): string[] => [...root.querySelectorAll("[data-part=steps] li")].map((li) => li.textContent?.trim() ?? "");

  it("lists every step so far and marks the current one", () => {
    show(opened([...started, step(1, "Reading the window"), step(2, "Clicking Export")]));
    expect(rows()).toEqual(["Reading the window", "Clicking Export"]);
    expect(root.querySelector("[data-part=steps] li:last-child")?.getAttribute("aria-current")).toBe("step");
  });

  it("adds a row for a new step without redrawing the earlier ones", () => {
    show(opened([...started, step(1, "Reading the window")]));
    const first = root.querySelector("[data-part=steps] li");
    show(opened([...started, step(1, "Reading the window"), step(2, "Clicking Export")]));
    expect(root.querySelector("[data-part=steps] li")).toBe(first);
  });

  it("names what was asked, with the time and a way to stop", () => {
    show(opened([...started, step(1, "Reading the window"), { type: "ui/tick", at: 65_000 }]));
    expect(text("[data-part=request]")).toBe("Export this report");
    expect(text("[data-part=elapsed]")).toBe("1:05");
    button("Stop").click();
    expect(intents).toContainEqual({ type: "stop" });
  });

  it("shows the whole answer, every line of it", () => {
    show(opened([...started, { type: "done", task: "t1", summary: "Saved the report.\nIt is on the Desktop.", steps: 1 }]));
    expect(root.querySelector("[data-part=answer]")?.textContent).toBe("Saved the report.\nIt is on the Desktop.");
  });

  it("asks a question with the action's name on its button", () => {
    const asked = opened([...started, { type: "confirm", task: "t1", id: "c1", question: "Send this reply to Mara?", allow: "Send" }]);
    show(asked);
    expect(text("[data-part=question]")).toBe("Send this reply to Mara?");
    expect(button("Send").disabled).toBe(true);
    show(reduce(asked, { type: "ui/partSeen", id: "c1", part: "question" }));
    button("Send").click();
    expect(intents).toEqual([{ type: "answer", allow: true }]);
  });

  it("offers only Dismiss once the task is done", () => {
    show(opened([...started, { type: "done", task: "t1", summary: "Saved it", steps: 1 }]));
    const result = [...root.querySelectorAll("[data-part=ask-foot] button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(result).toEqual(["Dismiss"]);
  });

  it("marks the steps of a dry run, which were not done", () => {
    show(opened([...started, step(1, "Reading the window"), { type: "step", task: "t1", n: 2, title: "Clicking Export", dry: true }]));
    expect([...root.querySelectorAll("[data-part=steps] li")].map((li) => li.getAttribute("data-dry"))).toEqual([null, "Dry run"]);
  });

  it.each(["Allow", ""])("words the button itself when the question names no verb of its own: %j", (allow) => {
    const asked = opened([...started, { type: "confirm", task: "t1", id: "c1", question: "Export is behind a menu. Do it?", allow }]);
    show(asked);
    expect(() => button("Allow")).not.toThrow();
    show({ ...asked, uiLocale: "uz" });
    expect(() => button("Ruxsat berish")).not.toThrow();
  });

  it("makes the allow button the primary one", () => {
    show(opened([...started, { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send" }]));
    expect(button("Send").classList.contains("primary")).toBe(true);
    expect(button("Skip").classList.contains("primary")).toBe(false);
  });

  it("shows a failure in full", () => {
    show(opened([...started, { type: "failed", task: "t1", reason: "Couldn't find Export", detail: "nothing changed" }]));
    expect(text("[data-part=answer]")).toBe("Couldn't find Export");
    expect(text("[data-part=detail]")).toBe("nothing changed");
  });

  it("collapses to the pill from its button and on Escape", () => {
    show(opened([...started, step(1, "Reading the window")]));
    button("Collapse").click();
    root.querySelector("[data-part=panel]")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(intents).toEqual([{ type: "close" }, { type: "close" }]);
  });

  it("goes back to the very same pill when collapsed", () => {
    show(state([...started, step(1, "Reading the window")]));
    const pill = root.querySelector("[data-part=pill]");
    show(opened([...started, step(1, "Reading the window")]));
    expect(root.querySelector("[data-part=pill]")).toBeNull();
    show(state([...started, step(1, "Reading the window"), { type: "ui/open" }, { type: "ui/close" }]));
    expect(root.querySelector("[data-part=pill]")).toBe(pill);
  });
});

describe("your move", () => {
  const working: OverlayInput[] = [...started, { type: "step", task: "t1", n: 1, title: "Typing the reply", dry: false }];

  it("shows why it paused, with Resume and Stop", () => {
    show(state([...working, { type: "paused", task: "t1", reason: "You are using the window the agent needs", resumable: true }]));
    expect(text("[data-part=title]")).toBe("You are using the window the agent needs");
    button("Resume").click();
    button("Stop").click();
    expect(intents).toEqual([{ type: "resume" }, { type: "stop" }]);
  });

  it.each(["mac", "windows", "linux"] as const)("opens from its Show steps button while paused, with no key on it, on %s", (platform) => {
    const keys = keyLabels(defaultBindings(platform), platform);
    createView(root, (intent) => intents.push(intent), () => keys, noHistory)(
      state([...working, { type: "paused", task: "t1", reason: "Paused", resumable: true }]),
    );
    const names = [...root.querySelectorAll("[data-part=pill] button")].map((b) => b.getAttribute("aria-label") ?? b.firstChild?.textContent);
    expect(names).toEqual(["Resume", "Show steps", "Stop"]);
    expect(button("Show steps").querySelector("kbd")).toBeNull();
    button("Show steps").click();
    expect(intents).toEqual([{ type: "open" }]);
  });

  it("offers no Resume while the agent waits for you to let go of the mouse, since it could not end that wait", () => {
    const waiting: OverlayInput = { type: "paused", task: "t1", reason: "Waiting until you stop using the mouse and keyboard", resumable: false };
    show(state([...working, waiting]));
    expect(text("[data-part=title]")).toBe("Waiting until you stop using the mouse and keyboard");
    expect(() => button("Resume")).toThrow();
    show(state([...working, waiting, { type: "ui/open" }]));
    expect(() => button("Resume")).toThrow();
    expect(() => button("Stop")).not.toThrow();
  });

  it("asks the question and names the action on its button", () => {
    show(state([...working, { type: "confirm", task: "t1", id: "c1", question: "Send this reply to Mara?", allow: "Send" }]));
    expect(text("[data-part=title]")).toBe("Send this reply to Mara?");
    button("Send").click();
    button("Skip").click();
    expect(intents).toEqual([
      { type: "answer", allow: true },
      { type: "answer", allow: false },
    ]);
  });

  it("says what was undone", () => {
    show(state([...working, { type: "undone", task: "t1", summary: "Moved 3 files back to Downloads" }]));
    expect(text("[data-part=title]")).toBe("Moved 3 files back to Downloads");
  });
});

describe("guide", () => {
  const mark = (n: number, title: string): OverlayInput => ({
    type: "guide", task: "t1", n, total: 2, title, shape: "circle", x: 1088, y: 295, w: 116, h: 56, label: `${n} · Click here`,
  });
  const guiding: OverlayInput[] = [...started, mark(1, "Click Export, top right"), mark(2, "Then choose PDF")];

  it("names the pointer and where it is in the sequence", () => {
    show(state(guiding));
    expect(text("[data-part=title]")).toBe("Click Export, top right");
    expect(text("[data-part=meta]")).toBe("Guide · 1 of 2");
  });

  it("offers Next, then Done on the last pointer", () => {
    show(state(guiding));
    button("Next").click();
    show(state([...guiding, { type: "ui/guideNext" }]));
    button("Done").click();
    expect(intents).toEqual([{ type: "guideNext" }, { type: "guideNext" }]);
  });
});

describe("guide steps from a live agent, whose count is not known", () => {
  const live = (n: number, title: string): OverlayInput => ({
    type: "guide", task: "t1", n, total: 0, title, shape: "none", x: 0, y: 0, w: 0, h: 0, label: title,
  });

  it("numbers the step without a total", () => {
    show(state([...started, live(1, "Click Export, top right")]));
    expect(text("[data-part=meta]")).toBe("Guide · step 1");
  });

  it("offers Next while the agent may add more steps", () => {
    show(state([...started, live(1, "Click Export")]));
    expect(() => button("Next")).not.toThrow();
  });

  it("offers Done on the last step once the agent has finished", () => {
    show(state([...started, live(1, "Click Export"), { type: "done", task: "t1", summary: "That's it", steps: 0 }]));
    expect(() => button("Done")).not.toThrow();
  });
});

describe("finished", () => {
  it("shows the result with a way to open it and to dismiss it", () => {
    show(state([...started, { type: "done", task: "t1", summary: "Saved Q3-revenue.pdf to Desktop", steps: 4 }]));
    expect(text("[data-part=title]")).toBe("Saved Q3-revenue.pdf to Desktop");
    button("Expand").click();
    button("Dismiss").click();
    expect(intents).toEqual([{ type: "open" }, { type: "dismiss" }]);
  });

  it.each(["pill", "panel"] as const)("says in the %s that the settings could not be read", (view) => {
    show({ ...state([{ type: "ui/settingsUnread", detail: "Private mode is on." }]), view });
    const shown = root.querySelector(`[data-part=${view}]`) as HTMLElement;
    expect(shown.textContent).toContain("Your settings could not be read");
    expect(shown.textContent).toContain("Private mode is on.");
    expect(shown.textContent).not.toContain("0:00");
    expect(shown.querySelector("[data-part=answer]")?.closest("[hidden]") ?? null).toBeNull();
    button("Dismiss").click();
    expect(intents).toEqual([{ type: "dismiss" }]);
  });

  it("shows why it failed and what state things are in", () => {
    show(state([...started, { type: "failed", task: "t1", reason: "Couldn't find Export in Ledger", detail: "nothing changed" }]));
    expect(text("[data-part=title]")).toBe("Couldn't find Export in Ledger");
    expect(text("[data-part=meta]")).toBe("nothing changed");
  });
});

describe("shortcut hints", () => {
  const MAC = keyLabels(defaultBindings("mac"), "mac");
  let labels: KeyLabels;
  const step: OverlayInput = { type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false };
  const working = state([...started, step]);
  const opened = (inputs: OverlayInput[]): OverlayState => state([...inputs, { type: "ui/open" }]);
  /** The key cap on the button whose visible label (or accessible name) is `name`. */
  const hint = (name: string): string => {
    const found = [...root.querySelectorAll("button")].find(
      (b) => b.firstChild?.textContent?.trim() === name || b.getAttribute("aria-label") === name,
    );
    if (found === undefined) throw new Error(`no button named ${name}`);
    return found.querySelector("kbd")?.textContent ?? "";
  };

  beforeEach(() => {
    labels = MAC;
    show = createView(root, (intent) => intents.push(intent), () => labels, noHistory);
  });

  it("shows only the keys that work from any app on the pill, which never has the keyboard", () => {
    show(working);
    expect(hint("Stop")).toBe("Esc Esc");
    show({ ...working, runsIn: "background" });
    expect(hint("Pause")).toBe("");
    show(state([...started, { type: "done", task: "t1", summary: "ok", steps: 1 }, { type: "ui/settle" }]));
    expect(hint("Expand")).toBe("⌥Space");
  });

  it("shows every key on the focused panel", () => {
    show({ ...opened([...started, step]), runsIn: "background" });
    expect(hint("Pause")).toBe("⌘P");
    expect(hint("Stop")).toBe("Esc Esc");
    expect(hint("Collapse")).toBe("⌥Space");
  });

  it("shows the mode keys while nothing runs", () => {
    show(state([{ type: "ui/open" }]));
    expect([hint("Act"), hint("Background"), hint("Dry run"), hint("Guide")]).toEqual(["⌘1", "⌘2", "⌘3", "⌘4"]);
  });

  it("shows the keys that answer a question", () => {
    show(opened([...started, { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send" }]));
    expect(hint("Send")).toBe("⌘↩");
    expect(hint("Skip")).toBe("⌘⌫");
  });

  it("opens History and Settings by icons that show their keys and say what they do", () => {
    show(state([{ type: "ui/open" }]));
    expect(hint("History")).toBe("⌘Y");
    expect(hint("Settings")).toBe("⌘,");
    expect(button("History").title).toBe("History: Your finished tasks. Open one to see how it ended.");
    expect(button("Settings").title).toBe("Settings: Appearance, shortcuts, privacy and safety.");
    for (const name of ["History", "Settings"]) button(name).click();
    expect(intents).toEqual([
      { type: "toggleDrawer", drawer: "history" },
      { type: "openPane", pane: "appearance" },
    ]);
  });

  it("draws no key caps when hints are switched off", () => {
    labels = NO_KEY_LABELS;
    show(opened([...started, step]));
    expect(root.querySelector("kbd")).toBeNull();
  });

  it("redraws the key caps when the bindings change", () => {
    show({ ...opened([...started, step]), runsIn: "background" });
    labels = { ...MAC, pause: "⌘K" };
    show({ ...opened([...started, step, { type: "ui/tick", at: 1_000 }]), runsIn: "background" });
    expect(hint("Pause")).toBe("⌘K");
  });

  it("keeps a key cap out of the button's accessible name", () => {
    show(opened([...started, step]));
    expect(root.querySelector("kbd")?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("icon buttons", () => {
  /** What the button draws: whether it has an icon, any text a font would place, and the square icon shape. */
  const drawn = (name: string): [boolean, string, boolean] => [
    button(name).querySelector("svg") !== null,
    button(name).textContent ?? "",
    button(name).classList.contains("icon"),
  ];

  it("draws Show steps on the pill as an icon, not a font character", () => {
    show(state([...started, { type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false }]));
    expect(drawn("Show steps")).toEqual([true, "", true]);
  });

  it("draws Collapse, History and Settings on the panel as icons", () => {
    show(state([{ type: "ui/open" }]));
    for (const name of ["Collapse", "History", "Settings"]) expect(drawn(name)).toEqual([true, "", true]);
  });

  it("draws Dismiss as an icon once the task is done", () => {
    show(state([...started, { type: "done", task: "t1", summary: "Saved", steps: 0 }]));
    expect(drawn("Dismiss")).toEqual([true, "", true]);
  });
});

describe("private mode", () => {
  const sharingMail: OverlayInput[] = [
    { type: "ui/setPreferences", chosen: { defaultView: "pill", sharing: { kind: "app", app: "Mail" } } },
    ...started,
  ];

  it("shows the shared app in the pill while the task runs", () => {
    show(state([...sharingMail, { type: "step", task: "t1", n: 1, title: "Reading the inbox", dry: false }]));
    expect(text("[data-part=pill] [data-part=tag]")).toBe("Sharing: Mail");
  });

  it("shows the shared app in the panel while the task runs", () => {
    show(state([...sharingMail, { type: "ui/open" }]));
    expect(text("[data-part=sharing]")).toBe("Sharing: Mail");
    expect(root.querySelector<HTMLElement>("[data-part=sharing]")?.hidden).toBe(false);
  });

  it("shows no sharing label when every app is shared", () => {
    show(state(started));
    expect(root.querySelector("[data-part=pill] [data-part=tag]")).toBeNull();
    show(state([...started, { type: "ui/open" }]));
    expect(root.querySelector<HTMLElement>("[data-part=sharing]")?.hidden).toBe(true);
  });
});

describe("a question's picture", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const MISSING = "No picture of the area could be shown, so this cannot be allowed.";
  const QUESTION = "Allow clicks in this area of Ledger, again and again until the time limit, as long as the cell is lit?";
  const working: OverlayInput[] = [...started, { type: "step", task: "t1", n: 1, title: "Watching the window", dry: false }];
  const ask = (preview?: unknown, extra: Record<string, unknown> = {}): OverlayInput =>
    ({ type: "confirm", task: "t1", id: "c1", question: QUESTION, allow: "Allow", preview, ...extra }) as OverlayInput;
  const images = (): HTMLImageElement[] => [...root.querySelectorAll("img")];
  /** The question's own buttons, in the panel or the pill. */
  const buttons = (): string[] =>
    [...root.querySelectorAll("[data-part=ask-foot] .actions button, [data-part=pill] button")].map(
      (b) => b.textContent?.trim() || (b.getAttribute("aria-label") ?? ""),
    );
  const missing = (): HTMLElement | null => root.querySelector<HTMLElement>("[data-part=picture-missing]");

  /**
   * Where things are in the panel, as the test lays them out: every element has no height until placed, as in
   * jsdom. `later` waits for `look()`, as the page waits for its next frame.
   */
  const sight = (() => {
    let boxes = new Map<Element, { top: number; bottom: number }>();
    let queued: (() => void)[] = [];
    let hidden = false;
    let shown: (() => void)[] = [];
    let hiding: (() => void)[] = [];
    // A clock of its own: time passes only through `wait`, and runs the timers that fall due.
    let clock = 0;
    let timers: { at: number; run: () => void }[] = [];
    const seeing: Seeing = {
      edges: (node) => boxes.get(node) ?? { top: 0, bottom: 0 },
      later: (run) => void queued.push(run),
      hidden: () => hidden,
      onShown: (run) => void shown.push(run),
      onHidden: (run) => void hiding.push(run),
      now: () => clock,
      after: (ms, run) => void timers.push({ at: clock + ms, run }),
    };
    return {
      seeing,
      reset(): void {
        boxes = new Map();
        queued = [];
        hidden = false;
        shown = [];
        hiding = [];
        clock = 0;
        timers = [];
      },
      /** The page stops being visible (its window covered or minimised), or becomes visible again. */
      setHidden(now: boolean): void {
        hidden = now;
        if (now) hiding.forEach((run) => run());
        else shown.forEach((run) => run());
      },
      /** Lets `ms` pass, running each timer as it falls due. */
      wait(ms: number): void {
        const end = clock + ms;
        for (;;) {
          const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
          if (next === undefined) break;
          timers = timers.filter((t) => t !== next);
          clock = Math.max(clock, next.at);
          next.run();
        }
        clock = end;
      },
      /** Lets `ms` pass without running any timer, as a page whose timers run late (WebKit offscreen, a busy page). */
      late(ms: number): void {
        clock += ms;
      },
      /** Lets a part that is in view stay there long enough to count as seen. */
      dwell(): void {
        this.wait(SEEN_AFTER_MS);
      },
      /** Places each part, by selector, at [top, bottom]; the panel's scroll area is `body`, the question's pinned footer `actions`. */
      place(parts: Record<string, [number, number]>): void {
        const selectors: Record<string, string> = {
          body: "[data-part=panel-body]",
          actions: "[data-part=ask-foot]",
          question: "[data-part=question]",
          picture: "[data-part=ask] img",
          screenText: "[data-part=screen-text]",
        };
        for (const [name, [top, bottom]] of Object.entries(parts)) {
          const node = root.querySelector(selectors[name] ?? name);
          if (node === null) throw new Error(`nothing to place for ${name}`);
          boxes.set(node, { top, bottom });
        }
      },
      /** Runs what waited for the page to be laid out. */
      look(): void {
        const now = queued;
        queued = [];
        for (const run of now) run();
      },
      /** The person scrolls the panel's body. */
      scroll(): void {
        root.querySelector("[data-part=panel-body]")?.dispatchEvent(new Event("scroll"));
      },
    };
  })();

  /** Everything in plain view: a tall scroll area with the question, the picture and the text in it. */
  const allInView = (): void => {
    sight.place({ body: [0, 1000], actions: [960, 1000], question: [10, 100], picture: [110, 400] });
    if (root.querySelector("[data-part=screen-text]:not([hidden])") !== null) sight.place({ screenText: [410, 500] });
    sight.look();
    sight.dwell();
  };

  /** The view and the reducer together, as the controller joins them: the view's reports reach the state. */
  function live(inputs: OverlayInput[]): { current: () => OverlayState; handle: (input: OverlayInput) => void } {
    sight.reset();
    let current = state(inputs);
    const handle = (input: OverlayInput): void => {
      current = reduce(current, input);
      draw(current);
    };
    const draw = createView(
      root,
      (intent) => {
        intents.push(intent);
        if (intent.type === "picture") handle({ type: intent.shown ? "ui/pictureShown" : "ui/pictureFailed", id: intent.id });
        if (intent.type === "seen") handle({ type: "ui/partSeen", id: intent.id, part: intent.part });
        if (intent.type === "close" || intent.type === "open") handle({ type: `ui/${intent.type}` });
      },
      () => NO_KEY_LABELS,
      noHistory,
      sight.seeing,
    );
    root.replaceChildren();
    draw(current);
    return { current: () => current, handle };
  }

  const load = (image: HTMLImageElement | undefined, width: number, height: number): void => {
    Object.defineProperty(image, "naturalWidth", { value: width, configurable: true });
    Object.defineProperty(image, "naturalHeight", { value: height, configurable: true });
    image?.dispatchEvent(new Event("load"));
  };

  it("opens the panel, with the whole question, the picture and the buttons, and offers Allow only once it is shown", () => {
    const view = live([...working, ask(PNG)]);
    expect(root.querySelector("[data-part=panel]")).not.toBeNull();
    expect(text("[data-part=question]")).toBe(QUESTION);
    const [image] = images();
    expect(image?.getAttribute("src")).toBe(PNG);
    expect(image?.getAttribute("alt")).toBe("The area the clicks are limited to");
    // Before the picture is drawn there is nothing to allow.
    expect(buttons()).toContain("Skip");
    expect(buttons()).not.toContain("Allow");
    expect(routeShortcut("allow", view.current())).toBeNull();
    load(image, 480, 300);
    expect(view.current().confirm?.picture).toBe("shown");
    // Drawn, but not yet looked at in the panel.
    expect(buttons()).not.toContain("Allow");
    allInView();
    expect(view.current().confirm?.seen).toEqual(["picture", "question"]);
    expect(routeShortcut("allow", view.current())).toEqual({ type: "answer", allow: true });
    expect(() => button("Allow")).not.toThrow();
    expect(missing()?.hidden).toBe(true);
    const question = root.querySelector("[data-part=question]") as Node;
    expect(question.compareDocumentPosition(image as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect((image as Node).compareDocumentPosition(button("Allow"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    button("Allow").click();
    expect(intents.at(-1)).toEqual({ type: "answer", allow: true });
  });

  it.each([
    ["a wrong prefix", "data:image/gif;base64,R0lGODlhAQABAAAAACw="],
    ["a javascript: URL", "javascript:alert(1)"],
    ["a remote URL", "https://example.com/a.png"],
    ["an SVG", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="],
    ["characters that are not base64", 'data:image/png;base64,x" onerror="alert(1)'],
    ["one over the length limit", `data:image/png;base64,${"A".repeat(98_304)}`],
    ["a number", 7],
    ["the parser's mark for one that may not be shown", ""],
  ])("for %s, says no picture could be shown and offers no Allow", (_name, preview) => {
    const view = live([...working, ask(preview)]);
    expect(routeShortcut("allow", view.current())).toBeNull();
    expect(images()).toEqual([]);
    expect(text("[data-part=question]")).toBe(QUESTION);
    expect(missing()?.hidden).toBe(false);
    expect(missing()?.textContent).toBe(MISSING);
    expect(buttons()).toEqual(["Skip"]);
  });

  it.each<[string, (image: HTMLImageElement | undefined) => void]>([
    ["fails to load", (image) => image?.dispatchEvent(new Event("error"))],
    ["is wider than 1024 px", (image) => load(image, 1025, 300)],
    ["is taller than 1024 px", (image) => load(image, 300, 1025)],
    ["decodes to nothing", (image) => load(image, 0, 0)],
  ])("when the picture %s, says no picture could be shown and offers no Allow", (_name, happen) => {
    const view = live([...working, ask(PNG)]);
    happen(images()[0]);
    expect(view.current().confirm?.picture).toBe("missing");
    expect(routeShortcut("allow", view.current())).toBeNull();
    expect(routeShortcut("skip", view.current())).toEqual({ type: "answer", allow: false });
    expect(images()).toEqual([]);
    expect(missing()?.hidden).toBe(false);
    expect(missing()?.textContent).toBe(MISSING);
    expect(buttons()).toEqual(["Skip"]);
  });

  describe("a command to be read whole", () => {
    const command: OverlayInput = {
      type: "confirm", task: "t1", id: "c1", question: `Run in Terminal: "${"ls ".repeat(400)}; rm x"?`, allow: "Run", whole: true,
    };

    const run = (): HTMLButtonElement | undefined =>
      [...root.querySelectorAll<HTMLButtonElement>("[data-part=ask-foot] .actions button")].find((b) => b.textContent === "Run");

    it("offers Run only once all of a long command was scrolled through", () => {
      live([...working, command]);
      sight.place({ body: [0, 300], actions: [240, 300], question: [10, 900] });
      sight.look();
      sight.dwell();
      expect(root.querySelector("[data-part=question]")?.textContent).toContain('; rm x"?');
      expect(buttons()).toContain("Skip");
      expect(run()?.disabled).toBe(true);
      expect(root.querySelector("[data-part=ask-foot]")?.textContent).toContain("Show the rest");
      const at = (scrolled: number): void => {
        sight.place({ question: [10 - scrolled, 900 - scrolled] });
        sight.scroll();
        sight.dwell();
      };
      at(710); // a jump to its end: what is between was not in view
      expect(run()?.disabled).toBe(true);
      at(470);
      expect(run()?.disabled).toBe(true);
      at(230);
      expect(run()?.disabled).toBe(false);
    });

    it("offers no Run in the pill", () => {
      const { handle } = live([...working, command]);
      handle({ type: "ui/close" });
      expect(buttons()).not.toContain("Run");
      expect(root.textContent).toContain("Open the panel to review");
    });
  });

  describe("below the fold", () => {
    const SCREEN = ["Invoices", "Row 3 · Paid"];
    /** A scroll area 300 px tall whose bottom 40 px the question's buttons cover; `by` is how far it is scrolled. */
    const layout = (by: number): void => {
      sight.place({
        body: [0, 300],
        actions: [260, 300],
        question: [10 - by, 120 - by],
        picture: [130 - by, 430 - by],
        screenText: [440 - by, 500 - by],
      });
    };

    it("offers Allow only once the picture, the question and the window's text have each been in view", () => {
      const view = live([...working, ask(PNG, { screen_text: SCREEN })]);
      load(images()[0], 480, 600);
      layout(0);
      sight.look();
      sight.dwell();
      // The question is in view, the top of the picture too, but not its bottom, nor the window's text.
      expect(view.current().confirm?.seen).toEqual(["question"]);
      expect(buttons()).toEqual(["Skip"]);
      expect(routeKey({ place: "Cmd+Enter", letter: "Cmd+Enter", typed: true }, defaultBindings("mac"), "mac", view.current())).toBeNull();
      // Scrolled so the window's text sits under the buttons: the picture's bottom is now in view, the text is not.
      layout(205);
      sight.scroll();
      sight.dwell();
      expect(view.current().confirm?.seen).toEqual(["question", "picture"]);
      expect(buttons()).toEqual(["Skip"]);
      // Scrolled further: the text is above the buttons.
      layout(250);
      sight.scroll();
      sight.dwell();
      expect(view.current().confirm?.seen).toEqual(["question", "picture", "screenText"]);
      expect(buttons()).toEqual(["Allow", "Skip"]);
      expect(routeKey({ place: "Cmd+Enter", letter: "Cmd+Enter", typed: true }, defaultBindings("mac"), "mac", view.current())).toEqual({ type: "answer", allow: true });
    });

    it("never offers Allow while nothing has any height, as when the panel is not laid out", () => {
      const view = live([...working, ask(PNG, { screen_text: SCREEN })]);
      load(images()[0], 480, 300);
      sight.look();
      sight.scroll();
      expect(view.current().confirm?.seen).toEqual([]);
      expect(buttons()).toEqual(["Skip"]);
    });

    it("counts nothing seen before the picture is drawn", () => {
      const view = live([...working, ask(PNG)]);
      layout(0);
      sight.look();
      sight.scroll();
      expect(view.current().confirm?.seen).toEqual([]);
    });
  });

  it("counts nothing seen while the page is hidden, and looks again once it can be seen", () => {
    const view = live([...working, ask(PNG)]);
    load(images()[0], 480, 300);
    sight.setHidden(true);
    allInView();
    sight.scroll();
    expect(view.current().confirm?.seen).toEqual([]);
    expect(buttons()).toEqual(["Skip"]);
    sight.setHidden(false);
    sight.dwell();
    expect(view.current().confirm?.seen).toEqual(["picture", "question"]);
    expect(buttons()).toEqual(["Allow", "Skip"]);
  });

  it("must be drawn and seen again after the panel is collapsed and opened, and Cmd+Enter does nothing meanwhile", () => {
    const view = live([...working, ask(PNG)]);
    load(images()[0], 480, 300);
    allInView();
    expect(buttons()).toContain("Allow");
    const first = images()[0];
    button("Collapse").click();
    expect(view.current().view).toBe("pill");
    expect(view.current().confirm).toMatchObject({ picture: "pending", seen: [] });
    expect(routeKey({ place: "Cmd+Enter", letter: "Cmd+Enter", typed: true }, defaultBindings("mac"), "mac", view.current())).toBeNull();
    expect(routeShortcut("allow", view.current())).toBeNull();
    // A late load of the picture let go of says nothing.
    load(first, 480, 300);
    expect(view.current().confirm?.picture).toBe("pending");
    button("Expand").click();
    const second = images()[0];
    expect(second).not.toBe(first);
    expect(buttons()).toEqual(["Skip"]);
    load(second, 480, 300);
    expect(buttons()).toEqual(["Skip"]);
    allInView();
    expect(buttons()).toEqual(["Allow", "Skip"]);
  });

  it("is drawn at a picture of exactly 1024 px each way", () => {
    const view = live([...working, ask(PNG)]);
    load(images()[0], 1024, 1024);
    expect(view.current().confirm?.picture).toBe("shown");
  });

  it("is never drawn from a state that holds a bad one", () => {
    const asked = { ...state([...working, ask(PNG)]) };
    show({ ...asked, confirm: { ...(asked.confirm as NonNullable<OverlayState["confirm"]>), preview: "javascript:alert(1)" } });
    expect(images()).toEqual([]);
  });

  it.each<[string, unknown]>([
    ["a valid one", PNG],
    ["an invalid one", "javascript:alert(1)"],
  ])("with %s, is never in the pill, which shows neither it nor Allow", (_name, preview) => {
    show(state([...working, ask(preview), { type: "ui/close" }]));
    expect(root.querySelector("[data-part=pill]")).not.toBeNull();
    expect(root.querySelector("[data-part=pill] img")).toBeNull();
    expect(text("[data-part=title]")).toBe("Open the panel to review");
    expect(buttons()).not.toContain("Allow");
    expect(root.innerHTML).not.toContain("base64");
    button("Expand").click();
    expect(intents.at(-1)).toEqual({ type: "open" });
  });

  it("leaves a question without a picture as it was, in the pill, with Allow", () => {
    show(state([...working, ask()]));
    expect(root.querySelector("[data-part=pill]")).not.toBeNull();
    expect(text("[data-part=title]")).toBe(QUESTION);
    expect(() => button("Allow")).not.toThrow();
    show(state([...working, ask(), { type: "ui/open" }]));
    expect(missing()?.hidden).toBe(true);
    expect(() => button("Allow")).not.toThrow();
  });

  it("shows the bridge's question, the text in the area and the assistant's words in their own labelled blocks, as text", () => {
    const screen_text = ["<b>Row 3</b>", '<img src=x onerror="alert(1)">'];
    const target = "the <script>alert(1)</script> cell";
    live([...working, ask(PNG, { screen_text, target })]);
    const block = (part: string): HTMLElement => root.querySelector(`[data-part=${part}]`) as HTMLElement;
    expect(block("question-block").querySelector(".ask-label")?.textContent).toBe("Dastyor");
    expect(block("screen-text").querySelector(".ask-label")?.textContent).toBe("Text in the area, as read from your window");
    expect(block("target").querySelector(".ask-label")?.textContent).toBe("Claude describes it as");
    expect([...block("screen-text").querySelectorAll("li")].map((li) => li.textContent)).toEqual(screen_text);
    expect(block("target").querySelector(".target-text")?.textContent).toBe(`“${target}”`);
    // Rendered literally: no element came from the text.
    expect(root.querySelector("[data-part=ask] b, [data-part=ask] script")).toBeNull();
    expect(root.querySelectorAll("img")).toHaveLength(1);
    // Three separate blocks, not one inside another.
    for (const [a, b] of [["question-block", "screen-text"], ["screen-text", "target"], ["question-block", "target"]] as const) {
      expect(block(a).contains(block(b))).toBe(false);
      expect(block(b).contains(block(a))).toBe(false);
    }
  });

  it("shows neither block when the screen text or the target broke their limits, and cannot be allowed", () => {
    const view = live([...working, ask(PNG, { screen_text: ["x".repeat(81)], target: "y".repeat(201) })]);
    expect(missing()?.hidden).toBe(false);
    expect(images()).toEqual([]);
    expect(buttons()).toEqual(["Skip"]);
    expect(routeShortcut("allow", view.current())).toBeNull();
    expect(root.querySelector<HTMLElement>("[data-part=screen-text]")?.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>("[data-part=target]")?.hidden).toBe(true);
    expect(root.textContent).not.toContain("x".repeat(81));
  });

  it.each<[string, OverlayInput]>([
    ["the question is answered", { type: "ui/answer", allow: false }],
    ["the task is stopped", { type: "stopped", task: "t1" }],
    ["the task is done", { type: "done", task: "t1", summary: "Clicked it", steps: 2 }],
  ])("goes when %s", (_name, input) => {
    show(state([...working, ask(PNG)]));
    expect(images()).toHaveLength(1);
    show(state([...working, ask(PNG), input]));
    expect(root.querySelector("img")).toBeNull();
    expect(root.innerHTML).not.toContain("base64");
  });

  it("is let go when the panel gives way to the pill", () => {
    show(state([...working, ask(PNG)]));
    const inPanel = images()[0];
    show(state([...working, ask(PNG), { type: "ui/close" }]));
    expect(inPanel?.isConnected).toBe(false);
    expect(inPanel?.hasAttribute("src")).toBe(false);
  });

  describe("taller than the panel: the scroll hint and Show the rest", () => {
    const SCREEN = ["Invoices", "Row 3 · Paid"];
    const HINT = "Scroll down to see the whole question; Take over appears once you have.";
    const takeOver = (extra: Record<string, unknown> = {}): OverlayInput =>
      ask(PNG, { allow: "Take over", screen_text: SCREEN, ...extra });
    const hint = (): HTMLElement | null => root.querySelector<HTMLElement>("[data-part=scroll-hint]");
    const showRest = (): HTMLButtonElement | null => root.querySelector<HTMLButtonElement>("[data-part=show-rest]");
    const seenIntents = (): Intent[] => intents.filter((intent) => intent.type === "seen");

    /**
     * The panel body as a scroll area 300 px tall over `height` px of content, its footer (hint and buttons) pinned
     * over its bottom 60 px. Setting `scrollTop` clamps as a browser does, and moves nothing until `follow()`.
     */
    function scrollArea(height: number): { body: HTMLElement; follow: (parts: Record<string, [number, number]>) => void } {
      const body = root.querySelector("[data-part=panel-body]") as HTMLElement;
      let top = 0;
      Object.defineProperty(body, "clientHeight", { value: 300, configurable: true });
      Object.defineProperty(body, "scrollHeight", { value: height, configurable: true });
      Object.defineProperty(body, "scrollTop", {
        configurable: true,
        get: () => top,
        set: (to: number) => void (top = Math.max(0, Math.min(height - 300, to))),
      });
      Object.defineProperty(root.querySelector("[data-part=ask-foot]"), "offsetHeight", { value: 60, configurable: true });
      return {
        body,
        /**
         * Lays the parts out at the current scroll position, then the browser's scroll event comes, and the person
         * stays there for SEEN_AFTER_MS.
         */
        follow(parts) {
          const moved = Object.fromEntries(Object.entries(parts).map(([name, [a, b]]) => [name, [a - top, b - top]]));
          sight.place({ body: [0, 300], actions: [240, 300], ...moved } as Record<string, [number, number]>);
          sight.scroll();
          sight.dwell();
        },
      };
    }
    const PARTS: Record<string, [number, number]> = { question: [10, 120], picture: [130, 430], screenText: [440, 500] };

    /** A question whose picture is drawn and looked at once, at the top: only the question is seen. */
    function tall(height = 560, extra: Record<string, unknown> = {}): ReturnType<typeof live> & ReturnType<typeof scrollArea> {
      const view = live([...working, takeOver(extra)]);
      load(images()[0], 480, 600);
      const area = scrollArea(height);
      sight.place({ body: [0, 300], actions: [240, 300], ...PARTS });
      sight.look();
      sight.dwell();
      return { ...view, ...area };
    }

    it("says to scroll while Allow is withheld for parts not yet in view, and offers Show the rest", () => {
      const view = tall();
      expect(view.current().confirm?.seen).toEqual(["question"]);
      expect(buttons()).toEqual(["Skip"]);
      expect(hint()?.textContent).toContain(HINT);
      expect(showRest()?.textContent).toBe("Show the rest");
      expect(showRest()?.disabled).toBe(false);
      // Near the question's buttons: in the same pinned footer, above them.
      const foot = root.querySelector("[data-part=ask-foot]") as HTMLElement;
      expect(foot.contains(hint())).toBe(true);
      expect(foot.firstElementChild).toBe(hint());
    });

    it("names the question's own allow button, not Take over", () => {
      tall(560, { allow: "Start clicking" });
      expect(buttons()).toEqual(["Skip"]);
      expect(hint()?.textContent).toContain("Scroll down to see the whole question; Start clicking appears once you have.");
      expect(hint()?.textContent).not.toContain("Take over");
    });

    it("says nothing before the parts were first looked for, as right after the picture is drawn", () => {
      live([...working, takeOver()]);
      load(images()[0], 480, 600);
      expect(buttons()).toEqual(["Skip"]);
      expect(hint()).toBeNull();
    });

    it("scrolls towards what is not seen, a page at most, reports nothing seen by itself, and goes once Allow is offered", () => {
      const view = tall();
      const before = seenIntents().length;
      showRest()?.click();
      // Scrolled down until the picture's bottom is 8 px inside the visible band (430 - 240 + 8), within one page
      // (300 - 60 covered - 24 kept); but nothing moved into view yet as far as the view knows: only the visibility
      // check, on the scroll event, decides what was seen.
      expect(view.body.scrollTop).toBe(198);
      expect(seenIntents()).toHaveLength(before);
      expect(view.current().confirm?.seen).toEqual(["question"]);
      expect(buttons()).toEqual(["Skip"]);
      view.follow(PARTS);
      expect(view.current().confirm?.seen).toEqual(["question", "picture"]);
      expect(hint()).not.toBeNull();
      showRest()?.click();
      expect(view.body.scrollTop).toBe(260);
      expect(view.current().confirm?.seen).toEqual(["question", "picture"]);
      view.follow(PARTS);
      expect(view.current().confirm?.seen).toEqual(["question", "picture", "screenText"]);
      expect(buttons()).toEqual(["Take over", "Skip"]);
      expect(hint()).toBeNull();
      expect(showRest()).toBeNull();
    });

    it("never puts Show the rest where Take over appears, however often it is pressed", () => {
      const view = tall();
      const pressed: HTMLButtonElement[] = [];
      for (let i = 0; i < 10 && showRest() !== null; i += 1) {
        const rest = showRest() as HTMLButtonElement;
        // Its own line, above the answer buttons, at the far end from the first answer button; never in their row.
        expect(rest.parentElement).toBe(hint());
        expect(hint()?.lastElementChild).toBe(rest);
        expect(rest.closest(".actions")).toBeNull();
        expect(hint()?.nextElementSibling).toBe(root.querySelector("[data-part=ask-foot] > .actions"));
        pressed.push(rest);
        rest.click();
        view.follow(PARTS);
      }
      const allow = button("Take over");
      expect(pressed.length).toBeGreaterThan(0);
      for (const rest of pressed) {
        expect(rest).not.toBe(allow);
        expect(rest.isConnected).toBe(false);
      }
      // Take over takes the first slot of the buttons row, which Show the rest never had: the line Show the rest was in
      // is gone, so what is now where it was is not Take over.
      expect(allow.parentElement?.firstElementChild).toBe(allow);
      expect(root.querySelector("[data-part=ask-foot]")?.firstElementChild).toBe(allow.parentElement);
    });

    it("after a jump to the bottom past parts not seen, says to scroll up and scrolls up to them", () => {
      // A question longer than the area, then a jump straight to the bottom: the question's end and the picture's top
      // were never in view, so Allow stays away; they are above, so the hint and the button go up.
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const area = scrollArea(1120);
      const parts: Record<string, [number, number]> = { question: [10, 280], picture: [290, 990], screenText: [1000, 1060] };
      area.follow(parts);
      sight.look();
      expect(hint()?.textContent).toContain("Scroll down to see the whole question;");
      area.body.scrollTop = 10_000;
      area.follow(parts);
      expect(area.body.scrollTop).toBe(820);
      expect(view.current().confirm?.seen).toEqual(["screenText"]);
      expect(buttons()).toEqual(["Skip"]);
      expect(hint()?.textContent).toContain("Scroll up to see the whole question; Take over appears once you have.");
      expect(showRest()?.disabled).toBe(false);
      const tops: number[] = [];
      for (let i = 0; i < 10 && showRest() !== null; i += 1) {
        const before = seenIntents().length;
        const rest = showRest() as HTMLButtonElement;
        expect(rest.parentElement).toBe(hint());
        rest.click();
        // Up by one page at most (240 visible - 24 kept), and nothing reported seen by the press itself.
        expect(seenIntents()).toHaveLength(before);
        tops.push(area.body.scrollTop);
        area.follow(parts);
      }
      expect(tops).toEqual([604, 388, 172]);
      expect(view.current().confirm?.seen).toEqual(["screenText", "picture", "question"]);
      expect(buttons()).toEqual(["Take over", "Skip"]);
      expect(showRest()).toBeNull();
    });

    it("cannot be pressed when nothing can scroll towards a part not seen", () => {
      // The text is under the footer and the area cannot scroll: the button can bring nothing into view.
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      scrollArea(300);
      sight.place({ body: [0, 300], actions: [240, 300], question: [10, 100], picture: [110, 230], screenText: [235, 290] });
      sight.look();
      sight.dwell();
      expect(view.current().confirm?.seen).toEqual(["picture", "question"]);
      expect(hint()).not.toBeNull();
      expect(showRest()?.disabled).toBe(true);
      expect(hint()?.textContent).toContain("Scroll to see the whole question;");
    });

    it("counts nothing seen while the footer covers the whole visible area", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      sight.place({ body: [0, 300], actions: [0, 300], ...PARTS });
      sight.look();
      sight.scroll();
      expect(view.current().confirm?.seen).toEqual([]);
      // A footer taller than the area, starting above it, covers it all too.
      sight.place({ actions: [-40, 300] });
      sight.scroll();
      expect(view.current().confirm?.seen).toEqual([]);
      expect(buttons()).toEqual(["Skip"]);
    });

    it("says nothing when the whole question fits and Take over is offered at once", () => {
      live([...working, takeOver()]);
      load(images()[0], 480, 300);
      allInView();
      sight.place({ screenText: [410, 500] });
      sight.scroll();
      expect(buttons()).toEqual(["Take over", "Skip"]);
      expect(hint()).toBeNull();
    });

    it("says nothing for a question without a picture, or one whose picture could not be shown", () => {
      show(state([...working, ask(), { type: "ui/open" }]));
      expect(button("Allow")).toBeDefined();
      expect(hint()).toBeNull();
      live([...working, takeOver()]);
      images()[0]?.dispatchEvent(new Event("error"));
      sight.place({ body: [0, 300], actions: [240, 300] });
      sight.look();
      sight.scroll();
      expect(buttons()).toEqual(["Skip"]);
      expect(hint()).toBeNull();
    });

    it("says nothing while the page cannot be seen, and says it again once it can", () => {
      const view = tall();
      expect(hint()).not.toBeNull();
      sight.setHidden(true);
      view.handle({ type: "ui/tick", at: 5_000 });
      expect(hint()).toBeNull();
      sight.setHidden(false);
      expect(view.current().confirm?.seen).toEqual(["question"]);
      expect(hint()).not.toBeNull();
    });

    it("says nothing on a hidden page even after a look, since Allow is withheld only for being hidden", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      sight.setHidden(true);
      sight.place({ body: [0, 300], actions: [240, 300], ...PARTS });
      sight.look();
      sight.scroll();
      expect(view.current().confirm?.seen).toEqual([]);
      expect(hint()).toBeNull();
    });

    it("keeps keyboard focus on Show the rest while it comes and goes, then in the question, never on Take over", () => {
      const view = tall();
      showRest()?.focus();
      // The rest comes into view and waits there, so the hint goes; it leaves before its time, so the hint is back.
      view.body.scrollTop = 230;
      sight.place({ body: [0, 300], actions: [270, 300], question: [-220, -110], picture: [-100, 200], screenText: [210, 270] });
      sight.scroll();
      expect(hint()).toBeNull();
      expect(document.activeElement).toBe(root.querySelector("[data-part=question]"));
      view.body.scrollTop = 0;
      sight.place({ body: [0, 300], actions: [240, 300], ...PARTS });
      sight.scroll();
      expect(document.activeElement).toBe(showRest());
      for (let i = 0; i < 10 && showRest() !== null; i += 1) {
        const rest = showRest() as HTMLButtonElement;
        // Pressing it again with the keyboard still works: focus did not fall back to the page in between.
        expect(document.activeElement).toBe(rest);
        rest.click();
        view.follow(PARTS);
      }
      expect(buttons()).toEqual(["Take over", "Skip"]);
      expect(document.activeElement).toBe(root.querySelector("[data-part=question]"));
      expect(document.activeElement).not.toBe(button("Take over"));
    });

    it("does not give a new question's Show the rest the focus the last question's had", () => {
      const view = tall();
      showRest()?.focus();
      // A new question comes while the hint has the focus; once its picture is drawn and its parts are looked for, its
      // own hint comes, which must not take the focus the last question's Show the rest had.
      view.handle(takeOver({ id: "c2" }));
      load(images()[0], 480, 600);
      expect(view.current().confirm?.id).toBe("c2");
      expect(hint()).toBeNull();
      const moved = document.activeElement;
      sight.place({ body: [0, 300], actions: [240, 300], ...PARTS });
      sight.look();
      sight.dwell();
      expect(hint()).not.toBeNull();
      expect(document.activeElement).toBe(moved);
      expect(document.activeElement).not.toBe(showRest());
    });

    it("does not take focus that is elsewhere when the hint goes", () => {
      const view = tall();
      view.body.tabIndex = -1;
      view.body.focus();
      showRest()?.click();
      view.follow(PARTS);
      showRest()?.click();
      view.follow(PARTS);
      expect(buttons()).toEqual(["Take over", "Skip"]);
      expect(document.activeElement).toBe(view.body);
    });

    /** Live regions whose words changed since the last call, by their words: what a screen reader would say. */
    function listen(): () => string[] {
      const watch = new MutationObserver(() => undefined);
      watch.observe(root, { childList: true, subtree: true, characterData: true });
      return () => {
        const regions = new Set<Element>();
        for (const record of watch.takeRecords()) {
          const inside = (record.target instanceof Element ? record.target : record.target.parentElement)?.closest("[role=status]");
          if (inside) regions.add(inside);
          for (const node of record.addedNodes) {
            if (!(node instanceof Element)) continue;
            for (const region of [node, ...node.querySelectorAll("[role=status]")]) {
              if (region.matches("[role=status]")) regions.add(region);
            }
          }
        }
        return [...regions]
          .filter((region) => region.isConnected)
          .map((region) => region.textContent ?? "")
          .filter((words) => words.includes("see the whole question"));
      };
    }

    it("tells a screen reader the hint once, not again each time it comes back with the same words", () => {
      const said = listen();
      const view = tall();
      expect(said()).toEqual([expect.stringContaining(HINT)]);
      // The rest comes into view and waits there, so the hint goes; it leaves before its time, so the hint is back.
      view.body.scrollTop = 230;
      sight.place({ body: [0, 300], actions: [270, 300], question: [-220, -110], picture: [-100, 200], screenText: [210, 270] });
      sight.scroll();
      expect(hint()).toBeNull();
      view.body.scrollTop = 0;
      sight.place({ body: [0, 300], actions: [240, 300], ...PARTS });
      sight.scroll();
      expect(hint()?.textContent).toContain(HINT);
      expect(said()).toEqual([]);
      // Once Take over is offered, nothing about scrolling is left for a screen reader to read, and nothing is said.
      showRest()?.click();
      view.follow(PARTS);
      showRest()?.click();
      view.follow(PARTS);
      expect(buttons()).toEqual(["Take over", "Skip"]);
      expect(said()).toEqual([]);
      expect(root.textContent).not.toContain("see the whole question");
    });

    it("tells a screen reader the hint again when its words change", () => {
      live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const area = scrollArea(1120);
      const parts: Record<string, [number, number]> = { question: [10, 280], picture: [290, 990], screenText: [1000, 1060] };
      area.follow(parts);
      sight.look();
      const said = listen();
      area.body.scrollTop = 10_000;
      area.follow(parts);
      expect(said()).toEqual([expect.stringContaining("Scroll up to see the whole question")]);
    });
  });

  describe("a part counts as seen only once it has stayed in view", () => {
    const SCREEN = ["Invoices", "Row 3 · Paid"];
    const takeOver = (extra: Record<string, unknown> = {}): OverlayInput => ask(PNG, { allow: "Take over", screen_text: SCREEN, ...extra });
    const hint = (): HTMLElement | null => root.querySelector<HTMLElement>("[data-part=scroll-hint]");
    const body = (): HTMLElement => root.querySelector("[data-part=panel-body]") as HTMLElement;
    /** A 300 px scroll area over `height` px, its footer pinned over the bottom 60 px; parts laid out at the scroll. */
    function area(height: number): (parts: Record<string, [number, number]>) => void {
      let top = 0;
      Object.defineProperty(body(), "clientHeight", { value: 300, configurable: true });
      Object.defineProperty(body(), "scrollHeight", { value: height, configurable: true });
      Object.defineProperty(body(), "scrollTop", {
        configurable: true,
        get: () => top,
        set: (to: number) => void (top = Math.max(0, Math.min(height - 300, to))),
      });
      return (parts) => {
        const moved = Object.fromEntries(Object.entries(parts).map(([name, [a, b]]) => [name, [a - top, b - top]]));
        sight.place({ body: [0, 300], actions: [240, 300], ...moved } as Record<string, [number, number]>);
        sight.scroll();
      };
    }
    const PARTS: Record<string, [number, number]> = { question: [10, 120], picture: [130, 430], screenText: [440, 500] };
    const seen = (view: { current: () => OverlayState }): string[] => [...(view.current().confirm?.seen ?? [])].sort();

    it("is not seen when it was in view for less than SEEN_AFTER_MS, then scrolled away", () => {
      // On a Mac (12-18) a question in view for a frame or two, then scrolled out, counted as seen, and Take over came
      // with the question out of view.
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(560);
      lay(PARTS);
      sight.look();
      sight.wait(100);
      body().scrollTop = 200;
      lay(PARTS);
      sight.wait(2000);
      expect(seen(view)).not.toContain("question");
    });

    it("is seen once it has stayed in view for SEEN_AFTER_MS, with no scroll in between", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      area(560)(PARTS);
      sight.look();
      sight.wait(SEEN_AFTER_MS - 1);
      expect(seen(view)).toEqual([]);
      sight.wait(1);
      expect(seen(view)).toEqual(["question"]);
    });

    it("keeps counting while the panel scrolls, as long as the part stays in view", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(560);
      lay(PARTS);
      sight.look();
      sight.wait(300);
      body().scrollTop = 5;
      lay(PARTS);
      sight.wait(200);
      expect(seen(view)).toEqual(["question"]);
    });

    it("starts again when the part leaves the area and comes back", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(560);
      lay(PARTS);
      sight.look();
      sight.wait(300);
      body().scrollTop = 200;
      lay(PARTS);
      sight.wait(50);
      body().scrollTop = 0;
      lay(PARTS);
      sight.wait(400);
      expect(seen(view)).toEqual([]);
      sight.wait(100);
      expect(seen(view)).toEqual(["question"]);
    });

    it("does not count a part a late look finds gone, however long ago its wait began", () => {
      // From a review (headless Chrome, real timers and scroll events): in view from 0 ms, out of view at 495.9 ms, the
      // scroll event handled at 507.5 ms. When it left is not known, so its wait is thrown away.
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(560);
      lay(PARTS);
      sight.look();
      sight.late(495);
      body().scrollTop = 200;
      sight.late(12);
      lay(PARTS);
      expect(seen(view)).toEqual([]);
      sight.wait(2000);
      expect(seen(view)).not.toContain("question");
    });

    it("does not count a part that leaves before its time, when no timer ran meanwhile", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(560);
      lay(PARTS);
      sight.look();
      sight.late(300);
      body().scrollTop = 200;
      lay(PARTS);
      expect(seen(view)).toEqual([]);
      sight.wait(2000);
      expect(seen(view)).not.toContain("question");
    });

    it("does not count time the page was hidden, when it leaves after the page is shown again", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(560);
      lay(PARTS);
      sight.look();
      sight.late(300);
      sight.setHidden(true);
      sight.late(1000);
      sight.setHidden(false);
      sight.late(100);
      body().scrollTop = 200;
      lay(PARTS);
      expect(seen(view)).toEqual([]);
      sight.wait(2000);
      expect(seen(view)).not.toContain("question");
    });

    it("starts again when Show all steps pushes a part out, with no scroll or resize of the area", () => {
      // From a review: the steps unfolded above the question moved it out of view, nothing looked, and the look due
      // at the end of its wait found it gone and counted it, the wait never broken.
      const steps = [2, 3, 4].map((n): OverlayInput => ({ type: "step", task: "t1", n, title: `Step ${n}`, dry: false }));
      const view = live([...working, ...steps, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(560);
      lay(PARTS);
      sight.look();
      sight.wait(150);
      sight.place({ body: [0, 300], actions: [240, 300], question: [310, 420], picture: [430, 730], screenText: [740, 800] });
      const stepsMore = root.querySelector<HTMLButtonElement>("[data-part=steps-more]");
      expect(stepsMore).not.toBeNull();
      stepsMore!.click();
      sight.wait(2000);
      expect(seen(view)).not.toContain("question");
    });

    it("starts again when the page is hidden while it waits", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      area(560)(PARTS);
      sight.look();
      sight.wait(300);
      sight.setHidden(true);
      sight.wait(1000);
      sight.setHidden(false);
      sight.wait(300);
      expect(seen(view)).toEqual([]);
      sight.wait(200);
      expect(seen(view)).toEqual(["question"]);
    });

    it("counts parts in view together at the same time: one wait for a question that fits", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 300);
      sight.place({ body: [0, 1000], actions: [960, 1000], question: [10, 100], picture: [110, 400], screenText: [410, 500] });
      sight.look();
      expect(buttons()).toEqual(["Skip"]);
      sight.wait(SEEN_AFTER_MS);
      expect(seen(view)).toEqual(["picture", "question", "screenText"]);
      expect(buttons()).toEqual(["Take over", "Skip"]);
    });

    it("needs the top and the bottom of a part taller than the panel each to stay in view", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(560);
      lay(PARTS);
      sight.look();
      sight.dwell();
      // The picture's top was in view long enough; its bottom never was.
      expect(seen(view)).toEqual(["question"]);
      body().scrollTop = 200;
      lay(PARTS);
      sight.wait(SEEN_AFTER_MS - 1);
      expect(seen(view)).toEqual(["question"]);
      sight.wait(1);
      expect(seen(view)).toEqual(["picture", "question"]);
    });

    it("does not count a part taller than the panel whose middle was jumped over", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const showRest = (): HTMLButtonElement | null => root.querySelector<HTMLButtonElement>("[data-part=show-rest]");
      const parts: Record<string, [number, number]> = { question: [10, 1200], picture: [1210, 1300], screenText: [1310, 1350] };
      const lay = area(1420);
      lay(parts);
      sight.look();
      sight.dwell();
      body().scrollTop = 1120; // straight to the end of it
      lay(parts);
      sight.dwell();
      expect(seen(view)).toEqual(["picture", "screenText"]);
      expect(buttons()).toEqual(["Skip"]);
      expect(hint()?.textContent).toContain("Scroll up");
      for (let i = 0; i < 10 && showRest() !== null; i += 1) {
        showRest()?.click();
        lay(parts);
        sight.dwell();
      }
      expect(seen(view)).toEqual(["picture", "question", "screenText"]);
      expect(buttons()).toEqual(["Take over", "Skip"]);
    });

    it("starts a part again when it is laid out at another height", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(900);
      lay({ question: [10, 400], picture: [410, 420], screenText: [430, 440] });
      sight.look();
      sight.dwell(); // its first 230 px
      body().scrollTop = 230;
      const narrow: Record<string, [number, number]> = { question: [10, 460], picture: [470, 480], screenText: [490, 500] };
      lay(narrow); // the panel became narrower: other lines are in those 230 px now
      sight.dwell();
      body().scrollTop = 300;
      lay(narrow);
      sight.dwell();
      expect(seen(view)).toEqual(["picture", "screenText"]);
    });

    it("says nothing about scrolling while every part not yet seen is in view and only waiting", () => {
      live([...working, takeOver()]);
      load(images()[0], 480, 300);
      sight.place({ body: [0, 300], actions: [240, 300], question: [10, 60], picture: [70, 180], screenText: [190, 230] });
      sight.look();
      expect(buttons()).toEqual(["Skip"]);
      expect(hint()).toBeNull();
      sight.dwell();
      expect(buttons()).toEqual(["Take over", "Skip"]);
      expect(hint()).toBeNull();
    });

    it("starts from nothing for a new question", () => {
      const view = live([...working, takeOver()]);
      load(images()[0], 480, 600);
      const lay = area(560);
      lay(PARTS);
      sight.look();
      sight.wait(300);
      view.handle({ type: "ui/answer", allow: false });
      view.handle(takeOver({ id: "c2" }));
      load(images()[0], 480, 600);
      lay(PARTS);
      sight.look();
      sight.wait(300);
      expect(view.current().confirm?.id).toBe("c2");
      expect(seen(view)).toEqual([]);
      sight.wait(200);
      expect(seen(view)).toEqual(["question"]);
    });
  });
});

describe("the steps, while a question is open", () => {
  const steps = Array.from({ length: 5 }, (_, i): OverlayInput => ({ type: "step", task: "t1", n: i + 1, title: `Step ${i + 1}`, dry: false }));
  const ask: OverlayInput = { type: "confirm", task: "t1", id: "c1", question: "Take over your mouse and keyboard?", allow: "Take over" } as OverlayInput;
  const shownRows = (): string[] =>
    [...root.querySelectorAll<HTMLElement>("[data-part=steps] li")].filter((row) => !row.hidden).map((row) => row.textContent ?? "");
  const more = (): HTMLButtonElement | null => root.querySelector<HTMLButtonElement>("[data-part=steps-more]:not([hidden])");

  it("are folded to the last one, so the question opens near the top; Show all steps unfolds them", () => {
    // On Linux, Windows and a Mac (12-18) the take-over question opened under the steps, and its picture went below
    // the panel: Take over came only after scrolling or "Show the rest", and recording scripts missed it.
    show(state([...started, ...steps, ask, { type: "ui/open" }]));
    expect(shownRows()).toEqual(["Step 5"]);
    expect(more()?.textContent).toBe("Show all 5 steps");
    expect(more()?.getAttribute("aria-expanded")).toBe("false");
    more()?.click();
    expect(shownRows()).toEqual(["Step 1", "Step 2", "Step 3", "Step 4", "Step 5"]);
    expect(more()?.textContent).toBe("Show less");
    expect(more()?.getAttribute("aria-expanded")).toBe("true");
    more()?.click();
    expect(shownRows()).toEqual(["Step 5"]);
  });

  it("are all shown again once the question is answered, and while none is open", () => {
    show(state([...started, ...steps, { type: "ui/open" }]));
    expect(shownRows()).toHaveLength(5);
    expect(more()).toBeNull();
    show(state([...started, ...steps, ask, { type: "ui/open" }, { type: "ui/answer", allow: false }, { type: "ui/open" }]));
    expect(shownRows()).toHaveLength(5);
    expect(more()).toBeNull();
  });

  it("offer nothing to unfold when there is only one step", () => {
    show(state([...started, steps[0] as OverlayInput, ask, { type: "ui/open" }]));
    expect(shownRows()).toEqual(["Step 1"]);
    expect(more()).toBeNull();
  });
});

describe("an area agreement", () => {
  const busy: OverlayInput = { type: "hands", task: "t1", state: "busy", agreement: "a1" };

  it("shows the stop key on a pill with no buttons, which could not be clicked", () => {
    show(state([...started, { type: "step", task: "t1", n: 1, title: "Clicking", dry: false }, busy]));
    expect(text("[data-part=pill] [data-part=title]")).toBe("Clicking in the area: press Esc to stop (moving the mouse also stops it)");
    expect(root.querySelectorAll("[data-part=pill] button")).toHaveLength(0);
  });

  it("shows the question, with its buttons, once one comes", () => {
    show(state([...started, busy, { type: "confirm", task: "t1", id: "c1", question: "Send this reply?", allow: "Send" }]));
    expect(text("[data-part=pill] [data-part=title]")).toBe("Send this reply?");
    expect(button("Send")).toBeDefined();
  });

  it("shows a notice when the bar could not be made clickable again", () => {
    const notice = "Dastyor could not be made clickable again: the bar may not take clicks. Restart it if it stays so.";
    show(state([...started, busy, { type: "hands", task: "t1", state: "free", agreement: "a1", notice }]));
    expect(text("[data-part=pill] [data-part=title]")).toBe(notice);
  });

  it("keeps a question's title over that notice, which goes under it", () => {
    const notice = "Dastyor could not be made clickable again: the bar may not take clicks. Restart it if it stays so.";
    show(
      state([
        ...started,
        busy,
        { type: "hands", task: "t1", state: "free", agreement: "a1", notice },
        { type: "confirm", task: "t1", id: "c1", question: "Send this reply?", allow: "Send" },
        { type: "ui/close" },
      ]),
    );
    expect(text("[data-part=pill] [data-part=title]")).toBe("Send this reply?");
    expect(text("[data-part=pill] [data-part=meta]")).toBe(notice);
    expect(button("Send")).toBeDefined();
  });
});

describe("looking again without animation frames", () => {
  it("runs once on a timer when no frame comes, and not again when one does", () => {
    const frames: FrameRequestCallback[] = [];
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    try {
      let runs = 0;
      PAGE_SEEING.later(() => (runs += 1));
      vi.advanceTimersByTime(LOOK_AGAIN_MS - 1);
      expect(runs).toBe(0);
      vi.advanceTimersByTime(1);
      expect(runs).toBe(1);
      frames.forEach((frame) => frame(0));
      expect(runs).toBe(1);

      PAGE_SEEING.later(() => (runs += 1));
      frames.at(-1)?.(0);
      expect(runs).toBe(2);
      vi.advanceTimersByTime(LOOK_AGAIN_MS);
      expect(runs).toBe(2);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  /** Makes the page hidden, or visible, as WebKit does when its window is covered or uncovered. */
  const setPageHidden = (hidden: boolean): void => {
    Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
    Object.defineProperty(document, "visibilityState", { value: hidden ? "hidden" : "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  it("does not look on a timer while the page is hidden, and looks once it becomes visible", () => {
    const frames: FrameRequestCallback[] = [];
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    try {
      setPageHidden(true);
      expect(PAGE_SEEING.hidden?.()).toBe(true);
      let runs = 0;
      PAGE_SEEING.later(() => (runs += 1));
      vi.advanceTimersByTime(LOOK_AGAIN_MS * 50);
      frames.forEach((frame) => frame(0));
      expect(runs).toBe(0);
      // Still hidden: another visibilitychange changes nothing.
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(LOOK_AGAIN_MS);
      expect(runs).toBe(0);
      setPageHidden(false);
      expect(PAGE_SEEING.hidden?.()).toBe(false);
      vi.advanceTimersByTime(LOOK_AGAIN_MS);
      expect(runs).toBe(1);
      // And only once.
      setPageHidden(true);
      setPageHidden(false);
      vi.advanceTimersByTime(LOOK_AGAIN_MS * 2);
      expect(runs).toBe(1);
    } finally {
      Reflect.deleteProperty(document, "hidden");
      Reflect.deleteProperty(document, "visibilityState");
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("says when the page can be seen again", () => {
    let shown = 0;
    PAGE_SEEING.onShown?.(() => (shown += 1));
    try {
      setPageHidden(true);
      expect(shown).toBe(0);
      setPageHidden(false);
      expect(shown).toBe(1);
    } finally {
      Reflect.deleteProperty(document, "hidden");
      Reflect.deleteProperty(document, "visibilityState");
    }
  });
});

describe("how a task ended", () => {
  const pill = (): HTMLElement => root.querySelector("[data-part=pill]") as HTMLElement;
  const settle: OverlayInput = { type: "ui/settle" };
  const done: OverlayInput = { type: "done", task: "t1", summary: "Sent the report to Mara\nand saved a copy", steps: 2 };
  const failed: OverlayInput = { type: "failed", task: "t1", reason: "Couldn't find Export", detail: "nothing changed" };

  it("shows the result's first line, then folds to a small Done with the result on hover", () => {
    show(state([...started, done]));
    expect(pill().dataset).toMatchObject({ outcome: "done", fresh: "true" });
    expect(text("[data-part=title]")).toBe("Sent the report to Mara");
    expect(root.querySelector(".dot")?.getAttribute("data-tone")).toBe("green");
    show(state([...started, done, settle]));
    expect(pill().dataset["outcome"]).toBe("done");
    expect(pill().dataset["size"]).toBe("chip");
    expect(text("[data-part=title]")).toBe("Done");
    expect(root.querySelector<HTMLElement>("[data-part=title]")?.title).toContain("Sent the report to Mara");
    button("Expand").click();
    expect(intents).toEqual([{ type: "open" }]);
  });

  it("names and explains its buttons in both languages, and leaves the agent's own words alone", () => {
    const titles = (): string[] => [...pill().querySelectorAll("button")].map((b) => b.title);
    const working = { ...state([...started, { type: "step", task: "t1", n: 1, title: "Typing", dry: false }]), runsIn: "dry" } as const;
    show(working);
    expect(titles()).toEqual(["Show steps: What was done so far.", "Pause: Holds the task until you resume it.", "Stop: Ends the task at once. Its key works in any app."]);
    show({ ...working, uiLocale: "uz" });
    expect(titles()).toEqual([
      "Qadamlar: Shu paytgacha nima qilinganini ko'rsatadi.",
      "Pauza: Siz davom ettirguningizcha ishni to'xtatib turadi.",
      "To'xtatish: Ishni darhol tugatadi. Klavishi istalgan ilovada ishlaydi.",
    ]);
    expect(text("[data-part=title]")).toBe("Typing");
    show({ ...reduce(working, { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send it" }), uiLocale: "uz" });
    expect(text("[data-part=title]")).toBe("Send?");
    expect(titles()).toEqual(["Send it", "Rad etish", "To'xtatish: Ishni darhol tugatadi. Klavishi istalgan ilovada ishlaydi."]);
    show(reduce({ ...working, uiLocale: "uz" }, { type: "ui/stop" }));
    expect(text("[data-part=title]")).toBe("To'xtatildi");
  });

  it("marks a Pause that works in any language, and sets Stop and Dismiss apart from the answers", () => {
    const marked = (name: string): string[] => [...pill().querySelectorAll<HTMLElement>(`button[data-${name}]`)].map((b) => b.getAttribute("aria-label") ?? b.firstChild?.textContent ?? "");
    const working = { ...state([...started, { type: "step", task: "t1", n: 1, title: "Typing", dry: false }]), runsIn: "dry", uiLocale: "uz" } as const;
    show(working);
    expect([marked("pauses"), marked("aside")]).toEqual([["Pauza"], ["To'xtatish"]]);
    show(reduce(working, { type: "paused", task: "t1", reason: "Paused", resumable: true }));
    expect(marked("pauses")).toEqual([]);
    show(state([...started, { type: "failed", task: "t1", reason: "No", detail: "" }]));
    expect(marked("aside")).toEqual(["Dismiss"]);
  });

  it.each<[string, Partial<OverlayState>, string]>([
    ["a plain task", {}, "short"],
    ["a notice about the bar", { handsNotice: "The bar cannot be clicked" }, "wide"],
    ["Private mode", { shared: "Mail" }, "wide"],
    ["why the helper ended", { notice: "Dastyor's helper ended" }, "wide"],
  ])("has the width for %s", (_, more, size) => {
    show({ ...state([...started, { type: "step", task: "t1", n: 1, title: "Typing", dry: false }]), ...more });
    expect(pill().dataset["size"]).toBe(size);
  });

  it.each<[string, OverlayInput[], boolean]>([
    ["a question", [{ type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send it" }], true],
    ["a failure", [{ type: "failed", task: "t1", reason: "No", detail: "" }], true],
    ["the notice while the agent clicks in an area", [{ type: "hands", task: "t1", agreement: "a1", state: "busy", until_ms: 3000 }], true],
    ["a step", [{ type: "step", task: "t1", n: 1, title: "Typing", dry: false }], false],
    ["a result", [done], false],
  ])("gives %s the lines it needs", (_, inputs, full) => {
    show(state([...started, ...inputs]));
    expect(pill().hasAttribute("data-full")).toBe(full);
  });

  it("does not fold over a notice about the bar", () => {
    show({ ...state([...started, done, settle]), handsNotice: "The bar cannot be clicked" });
    expect([pill().dataset["size"], text("[data-part=title]")]).toEqual(["wide", "The bar cannot be clicked"]);
  });

  describe("a pause that says something to act on", () => {
    const WARNS = "Paused: a step may have clicked 'Delete' (text on the screen), which you were not asked about. Look at the app, then resume or stop.";
    const pausedFor = (reason: string, resumable = true): OverlayState =>
      state([...started, { type: "step", task: "t1", n: 1, title: "Typing", dry: false }, { type: "paused", task: "t1", reason, resumable }]);

    it("shows the whole of it", () => {
      show(pausedFor(WARNS));
      expect([text("[data-part=title]"), pill().dataset["size"], pill().hasAttribute("data-full")]).toEqual([WARNS, "wide", true]);
    });

    it.each([
      "Paused: you used the mouse or keyboard",
      "Waiting until you stop using the mouse and keyboard",
    ])("leaves Stop under the hand that made the pause: %s", (reason) => {
      const working = [...started, { type: "step", task: "t1", n: 1, title: "Typing", dry: false }] as OverlayInput[];
      const shape = (): unknown[] => [pill().dataset["size"], pill().hasAttribute("data-full"), pill().querySelector(".actions")?.lastElementChild?.textContent];
      show(state(working));
      const before = shape();
      show(state([...working, { type: "paused", task: "t1", reason, resumable: !reason.startsWith("Waiting") }]));
      expect(shape()).toEqual(before);
      expect(root.querySelector<HTMLElement>("[data-part=title]")?.title).toBe(reason);
    });

    it("shows why the agent itself waits", () => {
      show(pausedFor("Waiting for the screen to be unlocked", false));
      expect([text("[data-part=title]"), pill().hasAttribute("data-full")]).toEqual(["Waiting for the screen to be unlocked", true]);
    });

    it("keeps to one line for a plain Pause", () => {
      show(pausedFor("Paused"));
      expect([pill().dataset["size"], pill().hasAttribute("data-full"), text("[data-part=title]")]).toEqual(["short", false, "Paused"]);
    });

    it("says the helper's own fixed reasons in Uzbek, and any other as it came", () => {
      const said = (reason: string): string => {
        show({ ...pausedFor(reason), uiLocale: "uz", view: "panel" });
        return text("[data-part=question]");
      };
      expect(said("Paused")).toBe("Pauzada");
      expect(said("Paused: you used the mouse or keyboard")).toBe("Pauza: sichqoncha yoki klaviaturani ishlatdingiz");
      expect(said("Waiting until you stop using the mouse and keyboard")).toBe("Sichqoncha va klaviaturani bo'shatishingizni kutyapti");
      expect(said(WARNS)).toBe(WARNS);
    });
  });

  it("folds a finished dry run to one line, and gives a dry run's step its room", () => {
    const dry = [{ type: "ui/setMode", mode: "dry" }, ...started, { type: "step", task: "t1", n: 1, title: "Would click", dry: true }] as OverlayInput[];
    show(state(dry));
    expect(pill().dataset["size"]).toBe("wide");
    show(state([...dry, done, settle]));
    expect([pill().dataset["size"], pill().hasAttribute("data-full")]).toEqual(["chip", false]);
  });

  it("does not fold under the pointer, and folds once it leaves", () => {
    show(state([...started, done]));
    const over = vi.spyOn(pill(), "matches").mockImplementation((selector) => selector === ":hover");
    show(state([...started, done, settle]));
    expect(pill().dataset["size"]).toBe("wide");
    over.mockRestore();
    pill().dispatchEvent(new MouseEvent("mouseleave"));
    expect(pill().dataset["size"]).toBe("chip");
    vi.spyOn(pill(), "matches").mockImplementation((selector) => selector === ":hover");
    show(state([...started, done, settle]));
    expect(pill().dataset["size"]).toBe("chip");
  });

  it("changes nothing else under the pointer", () => {
    show(state([...started, { type: "failed", task: "t1", reason: "No", detail: "" }]));
    vi.spyOn(pill(), "matches").mockImplementation((selector) => selector === ":hover");
    show(state([...started, { type: "failed", task: "t1", reason: "No", detail: "" }, settle]));
    expect(pill().hasAttribute("data-fresh")).toBe(false);
  });

  it("explains Next in a guide in both languages", () => {
    const guide = { ...state([...started, { type: "guide", task: "t1", n: 1, total: 2, title: "Click Export", shape: "circle", x: 0, y: 0, w: 1, h: 1, label: "" }]) };
    show(guide);
    expect(button("Next").title).toBe("Next: You did this one: go on.");
    show({ ...guide, uiLocale: "uz" });
    expect(button("Keyingi").title).toBe("Keyingi: Buni bajardingiz: davom eting.");
  });

  it("is as wide paused as working, so that Stop stays under your hand", () => {
    const working = [...started, { type: "step", task: "t1", n: 1, title: "Typing", dry: false }] as OverlayInput[];
    show(state(working));
    const size = pill().dataset["size"];
    show(state([...working, { type: "paused", task: "t1", reason: "Paused: you used the mouse or keyboard", resumable: true }]));
    expect([pill().dataset["size"], text("[data-part=title]")]).toEqual([size, "Paused"]);
    expect(root.querySelector<HTMLElement>("[data-part=title]")?.title).toBe("Paused: you used the mouse or keyboard");
  });

  it("marks a failure in its own colour with the reason, and keeps it after settling", () => {
    show(state([...started, failed, settle]));
    expect(pill().dataset["outcome"]).toBe("failed");
    expect(text("[data-part=title]")).toBe("Couldn't find Export");
    expect(text("[data-part=meta]")).toBe("nothing changed");
  });

  it("says Stopped in a neutral pill with Dismiss, and nothing that starts it again", () => {
    show(state([...started, { type: "ui/stop" }]));
    expect(pill().dataset).toMatchObject({ outcome: "stopped", fresh: "true" });
    expect(text("[data-part=title]")).toBe("Stopped");
    expect(root.querySelector(".dot")?.getAttribute("data-tone")).toBe("grey");
    expect([...pill().querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Dismiss"]);
  });

  it("marks the panel's result the same way when the panel is open", () => {
    show(state([...started, { type: "ui/open" }, done]));
    expect((root.querySelector(".result") as HTMLElement).dataset).toMatchObject({ outcome: "done", fresh: "true" });
  });

  it("leaves a running task unmarked", () => {
    show(state([...started, { type: "step", task: "t1", n: 1, title: "Reading the window", dry: false }]));
    expect(pill().hasAttribute("data-outcome")).toBe(false);
  });

  it("says on the pill and in the panel why the helper ended", () => {
    const reason = "The last task did not end, so Dastyor ended its helper";
    const ended = state([...started, { type: "helper_ended", reason }]);
    show(ended);
    expect(text("[data-part=pill] [data-part=title]")).toBe(reason);
    show({ ...ended, view: "panel" });
    expect(text("[data-part=note]")).toBe(reason);
  });

  it("offers only Dismiss after a dry run: the bar starts nothing", () => {
    show(state([{ type: "ui/setMode", mode: "dry" }, ...started, { type: "step", task: "t1", n: 1, title: "Would click", dry: true }, { type: "ui/open" }, done]));
    expect([...root.querySelectorAll("[data-part=ask-foot] button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Dismiss"]);
  });

  it("offers the way to put a failure right that Dastyor can name, and keeps the raw reason", () => {
    const failedWith = (reason: string, detail = ""): OverlayState => ({ ...state([...started, { type: "failed", task: "t1", reason, detail }]), view: "panel" });
    const offered = (): string[] => [...root.querySelectorAll("[data-part=ask-foot] button")].map((b) => b.textContent || (b.getAttribute("aria-label") ?? ""));
    show(failedWith("Accessibility permission not granted"));
    expect(text("[data-part=answer]")).toBe("Accessibility permission not granted");
    expect(text("[data-part=recovery-hint]")).toBe("Turn on Accessibility and Screen Recording for Dastyor Helper.");
    expect(offered()).toEqual(["Finish permissions", "Dismiss"]);
    (root.querySelector("[data-part=ask-foot] button") as HTMLElement).click();
    expect(intents).toEqual([{ type: "openWelcome" }]);
    show(failedWith("Couldn't find Export", "nothing changed"));
    expect(offered()).toEqual(["Dismiss"]);
    expect(root.querySelector<HTMLElement>("[data-part=recovery-hint]")?.hidden).toBe(true);
    show({ ...state([{ type: "ui/setPreferences", chosen: { defaultView: "pill", sharing: { kind: "unpicked" } } }, ...started]), view: "panel" });
    expect(text("[data-part=answer]")).toBe("Pick the app to share");
    button("Open Privacy").click();
    expect(intents.at(-1)).toEqual({ type: "openPane", pane: "privacy" });
  });
});

describe("the pill's line", () => {
  const title = (): string => text("[data-part=pill] [data-part=title]");

  it("shows a request of several lines on one while it thinks, and only that it thinks when there is none", () => {
    show({ ...state(started), request: "Open the calculator\nand add 2 and 2" });
    expect(title()).toBe("Thinking: Open the calculator and add 2 and 2");
    show({ ...state(started), request: "" });
    expect(title()).toBe("Thinking");
  });

  it("says a step is under way when it has no title", () => {
    show({ ...state([...started, { type: "step", task: "t1", n: 1, title: "Typing", dry: false }]), step: null });
    expect(title()).toBe("Working");
  });
});

describe("the History drawer", () => {
  const NOW = new Date(2026, 9, 14, 12, 0).getTime();
  const long = "Rename the screenshots on my Desktop by date\nand move them into a folder";
  const entry = (over: Partial<HistoryItem>): HistoryItem => ({
    atMs: NOW, request: long, mode: "act", outcome: "done", summary: "Renamed 14 files.", steps: 9, durationMs: 72_000, ...over,
  });
  const open: OverlayInput[] = [{ type: "ui/open" }, { type: "ui/toggleDrawer", drawer: "history" }];
  const rows = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>("[data-part=history-drawer] li")];
  const head = (row: number): HTMLButtonElement => rows()[row]?.querySelector("button") as HTMLButtonElement;
  const opened = (): boolean[] => rows().map((_, i) => head(i).getAttribute("aria-expanded") === "true");
  const settle = async (): Promise<void> => void (await new Promise((done) => setTimeout(done, 0)));
  let read: ReturnType<typeof vi.fn<() => Promise<HistoryItem[]>>>;

  beforeEach(() => {
    read = vi.fn(async () => [entry({}), entry({ request: "Fill in the form", outcome: "stopped", summary: "", mode: "dry", steps: 1, durationMs: null })]);
    show = createView(root, (intent) => intents.push(intent), () => NO_KEY_LABELS, read);
  });

  it("reads the finished tasks each time it opens, not while it stays open", async () => {
    show(state([{ type: "ui/open" }]));
    expect(read).not.toHaveBeenCalled();
    show(state(open));
    show(state([...open, { type: "ui/setMode", mode: "dry" }]));
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(rows().map((row) => row.querySelector(".past-request")?.textContent)).toEqual([long, "Fill in the form"]);
    show(state([{ type: "ui/open" }]));
    show(state(open));
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("opens one task at a time, with its whole request, how it ended and what it took", async () => {
    show(state(open));
    await settle();
    expect(opened()).toEqual([false, false]);
    head(0).click();
    expect(opened()).toEqual([true, false]);
    expect(rows()[0]?.querySelector(".past-summary")?.textContent).toBe("Renamed 14 files.");
    expect(rows()[0]?.querySelector(".past-meta")?.textContent).toBe("Act · 9 steps · 1m 12s");
    head(1).click();
    expect(opened()).toEqual([false, true]);
    expect(rows()[1]?.querySelector(".past-summary")?.textContent).toBe("Stopped");
    expect(rows()[1]?.querySelector(".past-meta")?.textContent).toBe("Dry run · 1 step");
    head(1).click();
    expect(opened()).toEqual([false, false]);
  });

  it("says when there is nothing, and when the history cannot be read", async () => {
    read.mockResolvedValueOnce([]);
    show(state(open));
    await settle();
    expect(text("[data-part=history-drawer]")).toBe("No finished tasks yet.");
    show(state([{ type: "ui/open" }]));
    read.mockRejectedValueOnce(new Error("disk"));
    show(state(open));
    await settle();
    expect(text("[data-part=history-drawer]")).toBe("The history could not be read: disk");
  });

  it("reads them again when a task ends while it is open, after the task was kept", async () => {
    const order: string[] = [];
    read.mockImplementation(async () => (order.push("read"), [entry({})]));
    show(state([...started, { type: "ui/open" }, { type: "ui/toggleDrawer", drawer: "history" }]));
    await settle();
    order.length = 0;
    show(state([...started, { type: "ui/open" }, { type: "ui/toggleDrawer", drawer: "history" }, { type: "done", task: "t1", summary: "Done.", steps: 1 }]));
    order.push("kept");
    await settle();
    expect(order).toEqual(["kept", "read"]);
  });

  it.each(["opened", "focused"])("leaves the list alone when a task ends while a row is %s", async (how) => {
    document.body.append(root);
    const running: OverlayInput[] = [...started, { type: "ui/open" }, { type: "ui/toggleDrawer", drawer: "history" }];
    show(state(running));
    await settle();
    const row = rows()[0];
    if (how === "opened") head(0).click();
    else head(0).focus();
    show(state([...running, { type: "done", task: "t1", summary: "Done.", steps: 1 }]));
    await settle();
    expect(rows()[0]).toBe(row);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("names a mode it does not know as it was written", async () => {
    read.mockResolvedValueOnce([entry({ mode: "watch" })]);
    show(state(open));
    await settle();
    expect(root.querySelector(".past-meta")?.textContent).toBe("watch · 9 steps · 1m 12s");
  });

  it("is in Uzbek as well, and is written again when the language changes", async () => {
    show(state(open));
    await settle();
    show({ ...state(open), uiLocale: "uz" });
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(rows()[0]?.querySelector(".past-meta")?.textContent).toBe("Bajarish · 9 qadam · 1 daq 12 s");
    expect(rows()[1]?.querySelector(".past-summary")?.textContent).toBe("To'xtatildi");
  });

  it("shows a request as text, never as markup", async () => {
    read.mockResolvedValueOnce([entry({ request: "<b>x</b>" })]);
    show(state(open));
    await settle();
    expect(root.querySelector(".past-request b")).toBeNull();
  });

  it("says on its button whether it is open", () => {
    show(state([{ type: "ui/open" }]));
    expect(button("History").getAttribute("aria-expanded")).toBe("false");
    show(state(open));
    expect(button("History").getAttribute("aria-expanded")).toBe("true");
  });

  it("cannot be opened over a question", () => {
    show(state([...started, { type: "ui/open" }, { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send" }]));
    expect(button("History").closest("[hidden]")).not.toBeNull();
    const asked = state([...started, { type: "ui/open" }, { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send" }, { type: "ui/toggleDrawer", drawer: "history" }]);
    show(asked);
    expect(root.querySelector<HTMLElement>("[data-part=history-drawer]")?.hidden).toBe(true);
  });
});

describe("the bar in Uzbek, its own language", () => {
  const uzbek = (inputs: OverlayInput[], preferences: Preferences = {}): OverlayState => inputs.reduce(reduce, initialState(preferences));

  it("is what a new bar speaks, and tells a screen reader so", () => {
    show(uzbek([{ type: "ui/open" }], { setupGaps: { accessibility: true, screen: false } }));
    expect(root.lang).toBe("uz");
    expect(text(".ready-title")).toBe("Dastyor tayyor");
    expect(text("[data-part=ready-tips]")).toContain("To'xtatish: Esc'ni ikki marta bosing");
    expect(text("[data-part=setup-banner]")).toContain("macOS ruxsati yetishmayapti: Accessibility.");
    expect([...root.querySelectorAll(".segment")].map((b) => b.firstChild?.textContent)).toEqual(["Bajarish", "Orqa fonda", "Faqat reja", "Ko'rsatish"]);
    show({ ...uzbek([{ type: "ui/open" }]), uiLocale: "en" });
    expect([root.lang, text(".ready-title")]).toEqual(["en", "Dastyor is ready"]);
  });

  it("asks, pauses and ends in it", () => {
    const working: OverlayInput[] = [...started, { type: "step", task: "t1", n: 1, title: "Typing", dry: false }, { type: "ui/open" }];
    show(uzbek([...working, { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Allow" }]));
    expect(text("[data-part=status]")).toBe("Javobingizni kutyapti");
    for (const name of ["Ruxsat berish", "Rad etish", "To'xtatish"]) expect(() => button(name)).not.toThrow();
    show(uzbek([...working, { type: "paused", task: "t1", reason: "Paused", resumable: true }]));
    expect(text("[data-part=status]")).toBe("Pauzada");
    expect(() => button("Davom etish")).not.toThrow();
    show(uzbek([...working, { type: "done", task: "t1", summary: "ok", steps: 1 }]));
    expect([text("[data-part=status]"), text("[data-part=answer]")]).toEqual(["Bajarildi", "ok"]);
    expect(() => button("Yopish")).not.toThrow();
  });
});
