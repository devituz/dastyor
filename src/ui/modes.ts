import type { OverlayMode } from "../core/protocol";
import type { KeyLabels } from "../core/shortcuts";

/** In this order; their keys, Cmd/Ctrl+1 to 4, follow it. */
export const MODES: readonly { mode: OverlayMode; key: keyof KeyLabels }[] = [
  { mode: "act", key: "modeAct" },
  { mode: "background", key: "modeBackground" },
  { mode: "dry", key: "modeDry" },
  { mode: "guide", key: "modeGuide" },
];
