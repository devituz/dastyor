import type { Intent } from "./intent";
import { isRunning, type OverlayState } from "./overlayState";
import type { Mode } from "./protocol";

/**
 * A request from Claude, passed on by the core. `request` names one that waits for the overlay: its start brings the
 * id back, or the overlay says it could not take it up.
 */
export type RemoteRequest =
  | { type: "drive"; text: string; mode: Mode; request?: string }
  | { type: "stop" }
  | { type: "set_mode"; mode: Mode; request?: string };

function startOf({ text, mode, request: remote }: Extract<RemoteRequest, { type: "drive" }>, state: OverlayState): Intent[] {
  if (isRunning(state.phase)) return remote === undefined ? [] : [{ type: "declineRemote", request: remote }];
  return [{ type: "drive", text, mode, ...(remote === undefined ? {} : { remote }) }];
}

/** What a remote request means for the overlay: the same intents a person would make. */
export function routeRemote(request: RemoteRequest, state: OverlayState): Intent[] {
  switch (request.type) {
    case "drive":
      return startOf(request, state);
    case "stop":
      return [{ type: "stop" }];
    case "set_mode":
      return [{ ...request, type: "agentSetsMode" }];
    default:
      return [];
  }
}
