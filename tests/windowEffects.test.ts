import { describe, expect, it } from "vitest";
import { initialState, reduce, type OverlayInput, type OverlayState } from "../src/core/overlayState";
import { windowEffects } from "../src/core/windowEffects";

const after = (from: OverlayState, inputs: OverlayInput[]): OverlayState => inputs.reduce(reduce, from);
const idle = initialState();
const prompt = after(idle, [{ type: "ui/open" }]);
const thinking = after(prompt, [{ type: "ui/drive", task: "t1", text: "Export this report", at: 0, asked: "act" }]);
const working = after(thinking, [{ type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false }]);
const done = after(working, [{ type: "done", task: "t1", summary: "Saved it", steps: 3 }]);
/** A task shown in the panel, as chosen in Settings, while the keyboard stays with the app you were in. */
const panelWorking = after(initialState({ defaultView: "panel" }), [
  { type: "ui/open" },
  { type: "ui/drive", task: "t1", text: "Export this report", at: 0, asked: "act" },
  { type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false },
]);
const types = (prev: OverlayState, next: OverlayState): string[] => windowEffects(prev, next).map((e) => e.type);

describe("windowEffects", () => {
  it("shows the bar and takes the keyboard when the prompt opens", () => {
    expect(types(idle, prompt)).toEqual(["show", "takeFocus"]);
  });

  it("hands the keyboard back to the app you were in once a task starts", () => {
    expect(types(prompt, thinking)).toContain("returnFocus");
  });

  it("starts listening for Esc twice once a task runs", () => {
    expect(windowEffects(prompt, thinking)).toContainEqual({ type: "escape", on: true });
  });

  it("stops listening for Esc when the task ends", () => {
    expect(windowEffects(working, done)).toContainEqual({ type: "escape", on: false });
  });

  it("does nothing between two running phases", () => {
    expect(windowEffects(thinking, working)).toEqual([]);
  });

  it("hides the bar and gives the keyboard back when the prompt closes", () => {
    expect(types(prompt, idle)).toEqual(["hide", "returnFocus"]);
  });

  it("gives the keyboard back after a question is answered in the bar", () => {
    const asked = after(working, [{ type: "confirm", task: "t1", id: "c", question: "Send?", allow: "Send" }]);
    const answered = after(asked, [{ type: "ui/answer", allow: true }]);
    expect(types(asked, answered)).toContain("returnFocus");
  });

  it("gives the keyboard back when the agent resumes", () => {
    const paused = after(working, [{ type: "paused", task: "t1", reason: "r", resumable: true }]);
    const resumed = after(paused, [{ type: "resumed", task: "t1" }]);
    expect(types(paused, resumed)).toContain("returnFocus");
  });

  it("gives the keyboard back when a task is stopped from the bar", () => {
    expect(types(working, after(working, [{ type: "ui/stop" }]))).toContain("returnFocus");
  });

  it("keeps a stopped task's notice on screen until it settles or is dismissed", () => {
    const stopped = after(working, [{ type: "ui/stop" }]);
    expect(types(working, stopped)).not.toContain("hide");
    for (const end of ["ui/settle", "ui/dismiss"] as const) expect(types(stopped, after(stopped, [{ type: end }]))).toEqual(["hide", "returnFocus"]);
  });

  it("records a finished task with what was asked and how it ended", () => {
    expect(windowEffects(working, done)).toContainEqual({
      type: "record",
      entry: { task: "t1", request: "Export this report", mode: "act", outcome: "done", summary: "Saved it", steps: 1, durationMs: 0 },
    });
  });

  it("records a task in the mode it ran in", () => {
    const planned = after(prompt, [{ type: "ui/drive", task: "t1", text: "Export the ledger", at: 0, asked: "dry" }]);
    const ended = after(planned, [{ type: "done", task: "t1", summary: "ok", steps: 0 }]);
    expect(windowEffects(planned, ended)).toContainEqual({ type: "record", entry: expect.objectContaining({ mode: "dry" }) });
  });

  it("records a failure", () => {
    const failed = after(working, [{ type: "failed", task: "t1", reason: "Couldn't find it", detail: "" }]);
    expect(windowEffects(working, failed)).toContainEqual({
      type: "record",
      entry: { task: "t1", request: "Export this report", mode: "act", outcome: "failed", summary: "Couldn't find it", steps: 1, durationMs: 0 },
    });
  });

  it("records a task that was stopped", () => {
    const stopped = after(working, [{ type: "ui/stop" }]);
    expect(windowEffects(working, stopped)).toContainEqual({
      type: "record",
      entry: { task: "t1", request: "Export this report", mode: "act", outcome: "stopped", summary: "", steps: 1, durationMs: 0 },
    });
  });

  it("records how long the task took", () => {
    const timed = after(working, [{ type: "ui/tick", at: 12_000 }]);
    const finished = after(timed, [{ type: "done", task: "t1", summary: "Saved it", steps: 3 }]);
    expect(windowEffects(timed, finished)).toContainEqual({
      type: "record",
      entry: { task: "t1", request: "Export this report", mode: "act", outcome: "done", summary: "Saved it", steps: 1, durationMs: 12_000 },
    });
    // Stopping forgets the elapsed time, so the record must come from the running state.
    expect(windowEffects(timed, after(timed, [{ type: "ui/stop" }]))).toContainEqual({
      type: "record",
      entry: { task: "t1", request: "Export this report", mode: "act", outcome: "stopped", summary: "", steps: 1, durationMs: 12_000 },
    });
  });

  it("records nothing when a finished task is dismissed", () => {
    const dismissed = after(done, [{ type: "ui/dismiss" }]);
    expect(types(done, dismissed)).toEqual(["hide", "returnFocus"]);
  });

  it("shows the bar without taking the keyboard when a task starts from elsewhere", () => {
    const external = after(idle, [{ type: "ui/drive", task: "t1", text: "x", at: 0, asked: "act" }]);
    expect(types(idle, external)).toEqual(["show", "escape"]);
  });

  it("does nothing when nothing changed", () => {
    expect(windowEffects(working, working)).toEqual([]);
  });

  describe("the panel", () => {
    it("takes the keyboard when opened over a running task", () => {
      expect(types(working, reduce(working, { type: "ui/open" }))).toEqual(["takeFocus"]);
    });

    it("gives the keyboard back when it collapses to the pill", () => {
      const panel = reduce(working, { type: "ui/open" });
      expect(types(panel, reduce(panel, { type: "ui/close" }))).toEqual(["returnFocus"]);
    });

    it("gives the keyboard back when a task comes while it is open", () => {
      const open = reduce(done, { type: "ui/open" });
      const next = reduce(open, { type: "ui/drive", task: "t2", text: "Now email it", at: 1, asked: "act" });
      expect(types(open, next).filter((t) => t === "returnFocus")).toEqual(["returnFocus"]);
    });

    it("is never taken by the agent's own progress", () => {
      const next = reduce(panelWorking, { type: "step", task: "t1", n: 2, title: "Typing", dry: false });
      expect(types(panelWorking, next)).toEqual([]);
    });
  });
});
