import type { Intent } from "./intent";
import { canAllow, isRunning, type OverlayState } from "./overlayState";
import { actionFor, type Bindings, type Platform, type PressedKeys } from "./shortcuts";

/** Turns a global shortcut into what it means right now, or `null` when it means nothing. */
export function routeShortcut(action: string, state: OverlayState): Intent | null {
  const running = isRunning(state.phase);
  switch (action) {
    case "toggle":
      return state.phase !== "idle" && state.focused ? { type: "close" } : { type: "open" };
    case "pause":
      if (!running) return null;
      if (state.phase !== "paused") return { type: "pause" };
      return state.resumable ? { type: "resume", byKey: true } : null;
    case "modeAct":
      return { type: "setMode", mode: "act" };
    case "modeDry":
      return { type: "setMode", mode: "dry" };
    case "modeGuide":
      return { type: "setMode", mode: "guide" };
    case "modeBackground":
      return { type: "setMode", mode: "background" };
    case "allow":
      // A question sent with a picture is allowed only once the picture is on screen.
      return canAllow(state) ? { type: "answer", allow: true } : null;
    case "skip":
      return state.phase === "confirm" ? { type: "answer", allow: false } : null;
    case "history":
      return { type: "toggleDrawer", drawer: "history" };
    case "settings":
      return { type: "openPane", pane: "appearance" };
    case "stop":
      return running ? { type: "stop" } : null;
    default:
      return null;
  }
}

/** Turns keys pressed in the focused panel into what they mean right now, or `null`. */
export function routeKey(pressed: PressedKeys, bindings: Bindings, platform: Platform, state: OverlayState): Intent | null {
  const action = actionFor(pressed, bindings, platform);
  return action === undefined ? null : routeShortcut(action, state);
}
