import { beforeEach, expect, it, vi } from "vitest";
import { defaultBindings } from "../src/core/shortcuts";
import type { Settings } from "../src/settings/api";

type Handler = (message: { payload: unknown }) => void;

/** The desktop core as the bar's page sees it: commands answered from a table, and events the test sends. */
function fakeCore(answers: Record<string, unknown>) {
  const callbacks: Handler[] = [];
  const listeners = new Map<string, Handler>();
  /** What the page listened for each time it said that it listens. */
  const heardBy: string[][] = [];
  const calls: [string, unknown][] = [];
  const invoke = async (command: string, args?: { event?: string; handler?: number }): Promise<unknown> => {
    calls.push([command, args]);
    if (command === "plugin:event|listen") listeners.set(args?.event ?? "", callbacks[args?.handler ?? 0] as Handler);
    if (command === "bar_listening") heardBy.push([...listeners.keys()]);
    const answer = answers[command] ?? null;
    if (command === "unread_settings") answers[command] = null;
    return answer;
  };
  const transformCallback = (handler: Handler): number => callbacks.push(handler) - 1;
  Object.assign(window, { __TAURI_INTERNALS__: { invoke, transformCallback } });
  /** What the page asked of the core by this command, in order. */
  const asked = (command: string): unknown[] => calls.filter(([name]) => name === command).map(([, args]) => args);
  return { answers, heardBy, asked, emit: (event: string, payload: unknown) => listeners.get(event)?.({ payload }) };
}

const text = (part: string): string | undefined => document.querySelector(`[data-part=${part}]`)?.textContent ?? undefined;

const SETTINGS: Settings = {
  uiLanguage: "uz", appearance: "pill", defaultView: "pill", mode: "act", confirmRisky: true, confirmAll: false, pauseOnInput: true,
  privateMode: false, privateApp: null, keepHistory: true, mcpEnabled: true, shortcuts: {}, showShortcutHints: true, setupSeen: true,
};

const start = async (answers: Record<string, unknown>): Promise<ReturnType<typeof fakeCore>> => {
  const core = fakeCore({ platform: "mac", get_bindings: defaultBindings("mac"), get_settings: SETTINGS, ...answers });
  vi.resetModules();
  await import("../src/main");
  await expect.poll(() => core.heardBy).toHaveLength(1);
  return core;
};

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  Object.assign(globalThis, { ResizeObserver: class { observe(): void {} } });
});

it("asks the core about the settings file, says when it listens, and shows a task that runs already", async () => {
  const settings = { ...SETTINGS, privateMode: true };
  const core = await start({ get_settings: settings, unread_settings: "A copy is kept." });
  await expect.poll(() => text("detail")).toBe("A copy is kept.");
  expect(text("answer")).toBe("Sozlamalaringizni o'qib bo'lmadi");
  core.answers["unread_settings"] = "Your last change replaced it.";
  core.emit("settings-changed", settings);
  await expect.poll(() => text("detail")).toBe("Your last change replaced it.");
  expect(core.heardBy).toHaveLength(1);
  expect(core.heardBy[0]).toEqual(expect.arrayContaining(["remote", "live-task", "agent-event", "open-bar"]));
  core.emit("live-task", { command: { task: "t1", text: "Export", mode: "act" }, elapsedMs: 0, events: [] });
  expect(document.getElementById("root")?.dataset["phase"]).toBe("thinking");
  expect([...document.querySelectorAll("#root button")].map((each) => each.firstChild?.textContent)).toContain("To'xtatish");
  // The app started again: its bar opens, and one that is open does not close.
  const collapse = (): Element | null => document.querySelector(`#root [aria-label^="Yig'ish"]`);
  expect(collapse()).toBeNull();
  for (let start = 0; start < 2; start++) {
    core.emit("open-bar", null);
    expect(collapse()).not.toBeNull();
  }
});

it("takes up what Claude asks for: the core hears of it, in the mode the person keeps", async () => {
  const core = await start({ get_settings: { ...SETTINGS, mode: "dry" } });
  core.emit("remote", { type: "drive", text: "Export the ledger", mode: "act", request: "q1" });
  await expect.poll(() => core.asked("send_command")).toHaveLength(1);
  const sent = JSON.parse((core.asked("send_command")[0] as { line: string }).line);
  expect(sent).toMatchObject({ dir: "command", type: "drive", text: "Export the ledger", mode: "dry", remote: "q1" });
  expect(document.getElementById("root")?.dataset["phase"]).toBe("thinking");
  // A second one while it runs is turned down, never queued.
  core.emit("remote", { type: "drive", text: "Delete it", mode: "act", request: "q2" });
  expect(core.asked("remote_declined")).toEqual([{ request: "q2" }]);
  expect(core.asked("send_command")).toHaveLength(1);
});

it("keeps the mode the person picks, and says which permissions are missing", async () => {
  const core = await start({ setup_gaps: { accessibility: true, screen: false } });
  core.emit("open-bar", null);
  await expect.poll(() => text("setup-banner")).toContain("Accessibility");
  [...document.querySelectorAll<HTMLElement>(".segment")].find((each) => each.textContent?.startsWith("Faqat reja"))?.click();
  expect(core.asked("keep_mode")).toEqual([{ mode: "dry" }]);
});
