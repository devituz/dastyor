import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import type { Platform } from "../core/shortcuts";
import { readable } from "../transport/tauriShell";
import type { HistoryItem, Settings, SettingsApi, SetupLine } from "./api";

export function tauriSettingsApi(platform: Platform): SettingsApi {
  return {
    load: () => invoke<Settings>("get_settings"),
    save: (settings) => readable(invoke<void>("save_settings", { settings })),
    bindings: () => invoke<Record<string, string>>("get_bindings"),
    platform: () => platform,
    history: () => invoke<HistoryItem[]>("list_history"),
    clearHistory: () => invoke<void>("clear_history"),
    runningApps: () => readable(invoke<string[]>("list_running_apps")),
    checkSetup: () => readable(invoke<SetupLine[]>("check_setup")),
    startAtLogin: () => readable(invoke<boolean>("start_at_login")),
    setStartAtLogin: (on) => readable(invoke<void>("set_start_at_login", { on })),
    version: getVersion,
  };
}
