import type { AskPart, Chosen, Drawer } from "./overlayState";
import type { Mode, OverlayMode } from "./protocol";

/** The Settings panes the overlay opens. */
export type Pane = "appearance" | "privacy";

/** What a person asked the overlay to do, by click or by key, or Claude through the core. */
export type Intent =
  | { type: "open" }
  | { type: "close" }
  /** Start a task that Claude carries out step by step, through MCP. `remote`: the waiting request this takes up. */
  | { type: "drive"; text: string; mode: Mode; remote?: string }
  /** The overlay cannot take up the waiting request now. */
  | { type: "declineRemote"; request: string }
  | { type: "stop" }
  | { type: "pause" }
  /** `byKey`: with the shortcut that also pauses. */
  | { type: "resume"; byKey?: true }
  | { type: "setMode"; mode: OverlayMode }
  /** Another agent's request to set the person's mode, answered under `request`. It lasts until the app closes. */
  | { type: "agentSetsMode"; mode: Mode; request?: string }
  | { type: "answer"; allow: boolean }
  /** The panel drew the open question's picture (`shown`), or could not. */
  | { type: "picture"; id: string; shown: boolean }
  /** A part of the open question has been wholly within the panel's visible scroll area. */
  | { type: "seen"; id: string; part: AskPart }
  /** The pill has no room for the whole of the open question, which goes to the panel. */
  | { type: "tallQuestion"; id: string }
  | { type: "guideNext" }
  /** The settings changed: the view a task goes to, and what the agent may see. */
  | { type: "setPreferences"; chosen: Chosen }
  | { type: "dismiss" }
  /** Opens History inside the panel, or closes it. */
  | { type: "toggleDrawer"; drawer: Drawer }
  /** Opens the Settings window on a pane. */
  | { type: "openPane"; pane: Pane }
  /** Opens the first-run window, where the permissions are given. */
  | { type: "openWelcome" };
