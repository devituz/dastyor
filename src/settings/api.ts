import type { View } from "../core/overlayState";
import type { OverlayMode } from "../core/protocol";
import type { Platform } from "../core/shortcuts";
import type { UiLocale } from "../core/uiLocale";

/** Where the bar opens: the top of the screen, or under the menu bar icon. */
export type Appearance = "pill" | "popover";

/** Mirrors `Settings` in src-tauri/src/settings.rs. */
export interface Settings {
  uiLanguage: UiLocale;
  appearance: Appearance;
  /** Where a task goes once it is sent: the steady pill, or the full panel. */
  defaultView: View;
  /** The mode the person last picked in the overlay, which starts in it. */
  mode: OverlayMode;
  confirmRisky: boolean;
  confirmAll: boolean;
  /** Pause before a click or keystroke when you have just used the mouse or keyboard. */
  pauseOnInput: boolean;
  /** The agent sees and acts only in `privateApp`, and nothing is written to History. */
  privateMode: boolean;
  /** The app Private mode shares, as computer-use names it; `null` until one is picked. */
  privateApp: string | null;
  keepHistory: boolean;
  /** Whether Claude may ask for tasks. Nothing else starts one. */
  mcpEnabled: boolean;
  shortcuts: Record<string, string>;
  /** Draw each button's shortcut on it in the overlay. */
  showShortcutHints: boolean;
  /** Whether the setup window was shown. The core never lets a save take it back. */
  setupSeen: boolean;
}

export interface HistoryItem {
  atMs: number;
  request: string;
  mode: string;
  outcome: string;
  summary: string;
  steps: number;
  /** How long the task took. Absent on entries written before durations were kept. */
  durationMs?: number | null;
}

/** One line of the setup check: mirrors `Line` in src-tauri/src/doctor.rs. */
export interface SetupLine {
  /** What was checked: a word that stays the same whatever `text` says. */
  name: string;
  status: "ok" | "warn" | "missing";
  text: string;
  /** What to do about it, or null when nothing is. */
  fix: string | null;
}

/** Everything the Settings window needs from the core. */
export interface SettingsApi {
  load(): Promise<Settings>;
  /** Rejects with a message a person can read. */
  save(settings: Settings): Promise<void>;
  bindings(): Promise<Record<string, string>>;
  platform(): Platform;
  history(): Promise<HistoryItem[]>;
  clearHistory(): Promise<void>;
  /** The apps that are running now. Rejects with a message a person can read. */
  runningApps(): Promise<string[]>;
  /** Takes several seconds: the check starts the agent's runtime. */
  checkSetup(): Promise<SetupLine[]>;
  /** Whether the system has Dastyor's login item switched on. Rejects with a message a person can read. */
  startAtLogin(): Promise<boolean>;
  /** Adds or removes the login item. Rejects with a message a person can read. */
  setStartAtLogin(on: boolean): Promise<void>;
  /** The version of this copy of Dastyor. */
  version(): Promise<string>;
}
