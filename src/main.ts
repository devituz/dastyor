// Starts the view this window was opened for. Wiring only: each part is tested on its own.
import { chosenIn, preferencesIn, type OverlayState, type SetupGaps } from "./core/overlayState";
import type { OverlayMode } from "./core/protocol";
import { routeRemote, type RemoteRequest } from "./core/remoteRouter";
import { routeShortcut } from "./core/shortcutRouter";
import { keysLabel, type Platform } from "./core/shortcuts";
import type { HistoryItem, Settings } from "./settings/api";
import { createSettingsView } from "./settings/settingsView";
import { tauriSettingsApi } from "./settings/tauriSettingsApi";
import { fakeHistory } from "./transport/fakeHistory";
import { FakeTransport } from "./transport/fakeTransport";
import { inTauri, listenJson, readable, tauriShell } from "./transport/tauriShell";
import { TauriTransport } from "./transport/tauriTransport";
import { attachBarDrag } from "./ui/barDrag";
import { keepBarSized, type Room } from "./ui/barRoom";
import { Controller, type LiveTask } from "./ui/controller";
import { createInkView } from "./ui/inkView";
import { keepPage } from "./ui/keepPage";
import { PanelKeys, previewShortcuts, shellShortcuts, type ShortcutSource } from "./ui/panelKeys";
import { createShellSync } from "./ui/shellSync";
import { createView } from "./ui/view";
import { createWelcomeView, type Permissions } from "./welcome/welcomeView";

const params = new URLSearchParams(location.search);
const root = document.getElementById("root") as HTMLElement;
document.documentElement.dataset["view"] = params.get("view") ?? "bar";
document.documentElement.dataset["shell"] = inTauri() ? "tauri" : "browser";

let taskCount = 0;
const newTaskId = (): string => `task-${Date.now().toString(36)}-${++taskCount}`;

const shortcutSource = (): Promise<ShortcutSource> =>
  inTauri() ? shellShortcuts(tauriShell) : Promise.resolve(previewShortcuts());

const readHistory = async (): Promise<HistoryItem[]> =>
  inTauri() ? ((await tauriShell.invoke("list_history")) as HistoryItem[]) : fakeHistory(Date.now());

const settingsNow = async (): Promise<Settings> => (await tauriShell.invoke("get_settings")) as Settings;

const keepMode = async (mode: OverlayMode): Promise<void> => void (await tauriShell.invoke("keep_mode", { mode }));
const unreadSettings = async (): Promise<string | null> => (await tauriShell.invoke("unread_settings")) as string | null;

async function startBar(): Promise<void> {
  const tauri = inTauri();
  const settings = tauri ? await settingsNow() : null;
  const demoForced = tauri && (await tauriShell.invoke("is_forced_demo")) === true;
  const transport = tauri && params.get("fake") !== "1" ? new TauriTransport(tauriShell) : new FakeTransport();
  let appearance = settings?.appearance ?? "pill";
  // The popover hangs from the menu bar icon; a bar at the top can be dragged.
  const movable = (): boolean => appearance !== "popover";
  const markMovable = (): void => void (document.documentElement.dataset["movable"] = String(movable()));
  markMovable();
  const keys = await PanelKeys.load(await shortcutSource());
  const sync = tauri ? createShellSync(tauriShell) : () => {};
  let controller: Controller | null = null;
  const show = createView(root, (intent) => controller?.handle(intent), () => keys.labels(), readHistory);
  let refreshSetupGaps: () => void = () => {};
  let lastPhase: OverlayState["phase"] = "idle";
  const render = (state: OverlayState): void => {
    show(state);
    sync(state);
    if (state.phase === "prompt" && lastPhase !== "prompt") refreshSetupGaps();
    lastPhase = state.phase;
  };
  controller = new Controller({
    transport,
    render,
    clock: () => Date.now(),
    newTaskId,
    openPane: (pane) => void tauriShell.invoke("open_settings", { pane }),
    openWelcome: () => void tauriShell.invoke("open_welcome"),
    declineRemote: (request) => void tauriShell.invoke("remote_declined", { request }),
    answerMode: (request, refusal) => void tauriShell.invoke("remote_mode_answered", { request, refusal }),
    preferences: { ...preferencesIn(settings), demoForced },
    keepMode: tauri ? keepMode : undefined,
    unreadSettings: tauri ? unreadSettings : undefined,
  });
  const active = controller;
  // Panel keys reach this window only while it has the keyboard; the global ones come as "shortcut" events.
  window.addEventListener("keydown", (event) => keys.press(event, active));
  window.addEventListener("keyup", (event) => keys.release(event));
  window.addEventListener("blur", () => keys.forget());

  if (!tauri) return startPreview(active);

  let gapsRev = 0;
  refreshSetupGaps = (): void => {
    const current = ++gapsRev;
    void (tauriShell.invoke("setup_gaps") as Promise<SetupGaps | null>)
      .then((gaps) => {
        if (current === gapsRev && gaps !== null) active.setSetupGaps(gaps);
      })
      .catch(() => {});
  };
  void listenJson<Settings>("settings-changed", (next) => {
    appearance = next.appearance;
    markMovable();
    active.handle({ type: "setPreferences", chosen: chosenIn(next) });
    void keys.reload().then(() => show(active.current));
    void active.tellUnreadSettings();
    refreshSetupGaps();
  });
  void active.tellUnreadSettings();
  refreshSetupGaps();
  // Claude's requests wait in the app until this listens.
  void Promise.all([
    listenJson<RemoteRequest>("remote", (request) => {
      for (const intent of routeRemote(request, active.current)) active.handle(intent);
    }),
    listenJson<LiveTask>("live-task", (task) => active.pickUp(task)),
    // The person started the app again while it runs: an open bar stays open.
    listenJson<null>("open-bar", () => active.handle({ type: "open" })),
  ])
    .then(() => tauriShell.invoke("bar_listening"))
    // Held requests then stay in the app and are never sent (none older than 5 s is): their clients stop waiting
    // on their own, and nothing starts late.
    .catch((error: unknown) => console.error("Dastyor: the bar could not listen for Claude", error));
  tauriShell.listen("shortcut", (action) => {
    const intent = routeShortcut(action, active.current);
    if (intent !== null) active.handle(intent);
  });
  attachBarDrag(root, tauriShell, movable, (run) => requestAnimationFrame(run));
  keepBarSized(root, {
    shell: tauriShell,
    page: window,
    schedule: (run) => requestAnimationFrame(run),
    hearRoom: (told) => void listenJson<Room>("bar-room", told),
    redraw: () => show(active.current),
  });
}

/** In a browser nothing asks for tasks: `?task=…` plays the scripted agent as if Claude had asked for that. */
function startPreview(bar: Controller): void {
  window.addEventListener("keydown", (event) => {
    if (event.altKey && event.code === "Space") {
      event.preventDefault();
      bar.toggle();
    }
  });
  const text = params.get("task");
  if (text === null) bar.toggle();
  else bar.handle({ type: "drive", text, mode: "act" });
}

function startInk(): void {
  void listenJson<OverlayState>("overlay-state", createInkView(root));
}

async function startSettings(): Promise<void> {
  const platform = (await tauriShell.invoke("platform")) as Platform;
  const view = await createSettingsView(root, tauriSettingsApi(platform), params.get("pane") ?? "appearance");
  void listenJson<string>("show-pane", (pane) => void view.show(pane));
  void listenJson<Settings>("settings-changed", (next) => view.update(next));
}

async function startWelcome(): Promise<void> {
  const platform = (await tauriShell.invoke("platform")) as Platform;
  await createWelcomeView(root, {
    permissions: () => readable(tauriShell.invoke("permission_status") as Promise<Permissions>),
    openGuide: async () => void (await tauriShell.invoke("open_permission_guide")),
    resetPermission: async (permission) => void (await readable(tauriShell.invoke("reset_permission", { permission }))),
    settings: settingsNow,
    watchSettings: (changed) => void listenJson<Settings>("settings-changed", changed),
    openShortcut: async () => {
      const bindings = (await tauriShell.invoke("get_bindings")) as Record<string, string>;
      return keysLabel(bindings["toggle"] ?? "", platform);
    },
    close: (open) => void tauriShell.invoke("close_welcome", { open }),
  });
}

const views: Record<string, () => void | Promise<void>> = {
  bar: startBar,
  ink: startInk,
  settings: startSettings,
  welcome: startWelcome,
};
if (import.meta.env.PROD) keepPage(window);
void (views[params.get("view") ?? "bar"] ?? startBar)();
