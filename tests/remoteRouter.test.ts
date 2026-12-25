import { describe, expect, it } from "vitest";
import { initialState, reduce, type OverlayInput, type OverlayState } from "../src/core/overlayState";
import { routeRemote } from "../src/core/remoteRouter";

const state = (inputs: OverlayInput[]): OverlayState => inputs.reduce(reduce, initialState());
const running = state([{ type: "ui/drive", task: "t1", text: "x", at: 0, asked: "act" }]);
const done = reduce(running, { type: "done", task: "t1", summary: "ok", steps: 0 });

describe("routeRemote", () => {
  it("starts what Claude asks for when nothing runs, in the asked mode", () => {
    for (const rest of [initialState(), state([{ type: "ui/open" }]), done, reduce(running, { type: "ui/stop" })]) {
      expect(routeRemote({ type: "drive", text: "Mail it to Dana", mode: "dry" }, rest)).toEqual([{ type: "drive", text: "Mail it to Dana", mode: "dry" }]);
    }
  });

  it("carries a waiting request's id to the start", () => {
    expect(routeRemote({ type: "drive", text: "Mail it", mode: "act", request: "q1" }, done)).toEqual([{ type: "drive", text: "Mail it", mode: "act", remote: "q1" }]);
  });

  it("does not interrupt a running task, and turns a waiting request down", () => {
    expect(routeRemote({ type: "drive", text: "x", mode: "act" }, running)).toEqual([]);
    expect(routeRemote({ type: "drive", text: "x", mode: "act", request: "q2" }, running)).toEqual([{ type: "declineRemote", request: "q2" }]);
  });

  it("stops", () => {
    expect(routeRemote({ type: "stop" }, running)).toEqual([{ type: "stop" }]);
  });

  it("changes mode", () => {
    expect(routeRemote({ type: "set_mode", mode: "guide", request: "q1" }, initialState())).toEqual([{ type: "agentSetsMode", mode: "guide", request: "q1" }]);
  });

  it.each(["teleport", "run_task", "start", "answer", "resume"])("ignores %s, which it does not know", (type) => {
    expect(routeRemote({ type, text: "x", mode: "act", allow: true } as never, running)).toEqual([]);
    expect(routeRemote({ type, text: "x", mode: "act", allow: true } as never, initialState())).toEqual([]);
  });
});
