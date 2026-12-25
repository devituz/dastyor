import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentMode, type AgentCommand, type AgentEvent, type Mode, type OverlayMode } from "../src/core/protocol";
import { MODE_BUSY, MODE_LOOSER, taskMode, type OverlayState, type Sharing } from "../src/core/overlayState";
import { routeRemote, type RemoteRequest } from "../src/core/remoteRouter";
import { routeShortcut } from "../src/core/shortcutRouter";
import type { AgentTransport, EventListener } from "../src/transport/transport";
import { Controller, HELPER_NOTICE_MS, NOTICE_MS, PAUSE_KEY_MS, RESULT_MS } from "../src/ui/controller";

class RecordingTransport implements AgentTransport {
  sent: AgentCommand[] = [];
  private listener: EventListener = () => {};
  send(command: AgentCommand): void {
    this.sent.push(command);
  }
  onEvent(listener: EventListener): () => void {
    this.listener = listener;
    return () => {};
  }
  deliver(event: AgentEvent): void {
    this.listener(event);
  }
}

let transport: RecordingTransport;
let shown: OverlayState[];
let controller: Controller;
let now: number;
let opened: string[];
const last = (): OverlayState => shown.at(-1) as OverlayState;

beforeEach(() => {
  vi.useFakeTimers();
  transport = new RecordingTransport();
  shown = [];
  now = 1_000;
  opened = [];
  let id = 0;
  controller = new Controller({
    transport,
    render: (state) => shown.push(state),
    clock: () => now,
    newTaskId: () => `t${++id}`,
    openPane: (pane) => opened.push(pane),
  });
});
afterEach(() => vi.useRealTimers());

/** Claude's request, as the core passes it on. */
const hear = (request: RemoteRequest, bar = controller): void => {
  for (const intent of routeRemote(request, bar.current)) bar.handle(intent);
};
const start = (text = "Export this report", mode: Mode = "act"): void => hear({ type: "drive", text, mode });

describe("the pause key, when its first key paused the task by itself", () => {
  const paused: AgentEvent = { type: "paused", task: "t1", reason: "Paused: you used the mouse or keyboard", resumable: true };
  const press = (): void => {
    const intent = routeShortcut("pause", last());
    if (intent !== null) controller.handle(intent);
  };
  const sent = (): string[] => transport.sent.slice(1).map(({ type }) => type);

  it("pauses, and goes on with the next press", () => {
    start();
    transport.deliver(paused);
    now += 120;
    press();
    expect(sent()).toEqual(["pause"]);
    expect(last().phase).toBe("paused");
    now += 300;
    press();
    expect(sent()).toEqual(["pause", "resume"]);
  });

  it("goes on when the task has been paused for a while, or by Pause", () => {
    start();
    transport.deliver(paused);
    now += PAUSE_KEY_MS;
    press();
    transport.deliver({ type: "resumed", task: "t1" });
    press();
    transport.deliver(paused);
    now += 300;
    press();
    expect(sent()).toEqual(["resume", "pause", "resume"]);
  });

  it("counts from this task's own pause, not from one of a task before", () => {
    start();
    transport.deliver(paused);
    controller.handle({ type: "stop" });
    transport.deliver({ type: "stopped", task: "t1" });
    now += 60_000;
    start("Another");
    transport.deliver({ ...paused, task: "t2" });
    now += 120;
    press();
    expect(transport.sent.at(-1)).toEqual({ type: "pause", task: "t2" });
  });

  it("leaves the Resume button alone", () => {
    start();
    transport.deliver(paused);
    controller.handle({ type: "resume" });
    expect(sent()).toEqual(["resume"]);
  });
});

describe("Controller", () => {
  it("opens a Settings pane without changing the overlay", () => {
    const before = shown.length;
    controller.handle({ type: "openPane", pane: "appearance" });
    expect(opened).toEqual(["appearance"]);
    expect(shown).toHaveLength(before);
  });

  it("renders the idle state at once", () => {
    expect(last().phase).toBe("idle");
  });

  it("sends what Claude asked for as a drive command", () => {
    start();
    expect(transport.sent).toEqual([{ type: "drive", task: "t1", text: "Export this report", mode: "act" }]);
    expect(last().phase).toBe("thinking");
  });

  it("starts nothing by itself: opening, closing and picking a mode send no command", () => {
    controller.handle({ type: "open" });
    controller.handle({ type: "setMode", mode: "dry" });
    controller.handle({ type: "toggleDrawer", drawer: "history" });
    controller.handle({ type: "close" });
    expect(transport.sent).toEqual([]);
  });

  it("does not drive while a task runs", () => {
    start();
    controller.handle({ type: "drive", text: "Something else", mode: "act" });
    expect(transport.sent).toHaveLength(1);
  });

  it("sends nothing for an empty request", () => {
    start("  ");
    expect(transport.sent).toEqual([]);
  });

  it.each<[OverlayMode, Mode, OverlayMode]>([
    ["act", "act", "act"], ["act", "dry", "dry"], ["act", "guide", "guide"],
    ["background", "act", "background"], ["background", "dry", "dry"],
    ["dry", "act", "dry"], ["dry", "guide", "guide"], ["guide", "act", "guide"], ["guide", "dry", "dry"],
  ])("in %s mode of the person, runs what Claude asks for in %s as %s, and leaves the person's mode", (mine, asked, runs) => {
    controller.handle({ type: "setMode", mode: mine });
    start("Export the ledger", asked);
    expect(transport.sent).toEqual([{ type: "drive", task: "t1", text: "Export the ledger", ...agentMode(runs) }]);
    expect([last().mode, taskMode(last())]).toEqual([mine, runs]);
    transport.deliver({ type: "done", task: "t1", summary: "ok", steps: 0 });
    controller.handle({ type: "dismiss" });
    expect([last().mode, taskMode(last())]).toEqual([mine, mine]);
  });

  describe("Claude's waiting request", () => {
    let declined: string[];
    let answered: [string, string | null][];
    let remote: Controller;
    beforeEach(() => {
      declined = [];
      answered = [];
      let id = 0;
      remote = new Controller({
        transport,
        render: (state) => shown.push(state),
        clock: () => now,
        newTaskId: () => `r${++id}`,
        openPane: (pane) => opened.push(pane),
        declineRemote: (request) => declined.push(request),
        answerMode: (request, refusal) => answered.push([request, refusal]),
      });
    });
    afterEach(() => remote.dispose());
    const drives = (mode: Mode, request: string, text = "Export the ledger"): void => hear({ type: "drive", text, mode, request }, remote);

    it("is named by the drive that takes it up", () => {
      drives("act", "q1", "Export it");
      expect(transport.sent).toEqual([{ type: "drive", task: "r1", text: "Export it", mode: "act", remote: "q1" }]);
      remote.handle({ type: "stop" });
      drives("act", "q2", "Mail it");
      expect(transport.sent.at(-1)).toEqual({ type: "drive", task: "r2", text: "Mail it", mode: "act", remote: "q2" });
      expect(declined).toEqual([]);
    });

    it("is turned down when the overlay cannot start it, and no command names it", () => {
      drives("act", "q0", "First");
      drives("act", "q1", "Second");
      remote.handle({ type: "drive", text: "Third", mode: "act", remote: "q2" });
      transport.deliver({ type: "done", task: "r1", summary: "ok", steps: 0 });
      drives("act", "q3", "   ");
      remote.handle({ type: "declineRemote", request: "q4" });
      expect(declined).toEqual(["q1", "q2", "q3", "q4"]);
      expect(transport.sent).toEqual([{ type: "drive", task: "r1", text: "First", mode: "act", remote: "q0" }]);
    });

    it("is turned down while Private mode has no app picked", () => {
      remote.handle({ type: "setPreferences", chosen: { defaultView: "pill", sharing: { kind: "unpicked" } } });
      drives("act", "q1");
      expect([declined, transport.sent, opened]).toEqual([["q1"], [], ["privacy"]]);
      expect(last()).toMatchObject({ phase: "failed", cause: "pickApp" });
    });

    it("leaves no task on screen when the core refused it, as its request ran out", () => {
      drives("act", "q1", "Export the ledger and mail it");
      transport.deliver({ type: "stopped", task: "r1" });
      expect(last()).toMatchObject({ task: null, request: "" });
    });

    it("leaves the person's mode alone when the page is loaded again while it runs", () => {
      remote.handle({ type: "setMode", mode: "dry" });
      remote.pickUp({ command: { task: "t9", text: "Export", mode: "act" }, elapsedMs: 0, events: [] });
      expect([last().mode, taskMode(last())]).toEqual(["dry", "act"]);
      transport.deliver({ type: "stopped", task: "t9" });
      expect([last().mode, taskMode(last())]).toEqual(["dry", "dry"]);
    });

    describe("to set the mode", () => {
      const asks = (mode: Mode, request = "m1"): void => hear({ type: "set_mode", mode, request }, remote);
      const mine = (mode: OverlayMode): void => remote.handle({ type: "setMode", mode });
      const runs = (): unknown => {
        drives("act", "q1", "Delete the old invoices");
        return transport.sent.at(-1);
      };

      it.each<[OverlayMode, Mode, OverlayMode]>([
        ["act", "dry", "dry"], ["act", "guide", "guide"], ["background", "dry", "dry"], ["background", "guide", "guide"],
        ["dry", "guide", "guide"], ["guide", "dry", "dry"], ["act", "act", "act"], ["background", "act", "background"], ["dry", "dry", "dry"],
      ])("from %s to %s leaves %s, and says it is taken", (from, to, then) => {
        mine(from);
        asks(to);
        expect([last().mode, answered]).toEqual([then, [["m1", null]]]);
        expect(runs()).toMatchObject({ type: "drive", ...agentMode(then) });
      });

      it.each<OverlayMode>(["dry", "guide"])("from %s to act is refused with the reason, and the next request still clicks nothing", (from) => {
        mine(from);
        asks("act");
        expect([last().mode, answered]).toEqual([from, [["m1", MODE_LOOSER]]]);
        expect(runs()).toMatchObject({ type: "drive", mode: from });
      });

      it("is refused to every agent after one made it stricter, and the person's own pick always counts", () => {
        asks("dry", "m1");
        asks("act", "m2");
        expect([last().mode, answered]).toEqual(["dry", [["m1", null], ["m2", MODE_LOOSER]]]);
        mine("act");
        expect(last().mode).toBe("act");
      });

      it("is refused while a task runs", () => {
        drives("dry", "q1");
        asks("guide");
        transport.deliver({ type: "done", task: "r1", summary: "ok", steps: 0 });
        expect([last().mode, answered]).toEqual(["act", [["m1", MODE_BUSY]]]);
      });
    });
  });

  it("shows what the agent reports", () => {
    start();
    transport.deliver({ type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false });
    expect(last()).toMatchObject({ phase: "working", step: { title: "Clicking Export" } });
  });

  it("stops the task, says so for a few seconds, and goes away", () => {
    start();
    controller.handle({ type: "stop" });
    expect(transport.sent.at(-1)).toEqual({ type: "stop", task: "t1" });
    expect(last().phase).toBe("stopped");
    now += NOTICE_MS - 1_000;
    vi.advanceTimersByTime(1_000);
    expect(last().phase).toBe("stopped");
    now += 1_000;
    vi.advanceTimersByTime(1_000);
    expect(last().phase).toBe("idle");
  });

  it("shows a finished task fresh for a few seconds, then keeps its result", () => {
    start();
    transport.deliver({ type: "done", task: "t1", summary: "Sent the report", steps: 1 });
    expect(last()).toMatchObject({ phase: "done", fresh: true });
    now += RESULT_MS - 1_000;
    vi.advanceTimersByTime(1_000);
    expect(last().fresh).toBe(true);
    now += 1_000;
    vi.advanceTimersByTime(1_000);
    expect(last()).toMatchObject({ phase: "done", fresh: false, message: "Sent the report" });
  });

  it("sends no stop when nothing is running", () => {
    controller.handle({ type: "stop" });
    expect(transport.sent).toEqual([]);
  });

  it("pauses and resumes the agent", () => {
    start();
    controller.handle({ type: "pause" });
    controller.handle({ type: "resume" });
    expect(transport.sent.slice(1)).toEqual([
      { type: "pause", task: "t1" },
      { type: "resume", task: "t1" },
    ]);
  });

  it("answers the question that was asked", () => {
    start();
    transport.deliver({ type: "confirm", task: "t1", id: "c7", question: "Send?", allow: "Send" });
    controller.handle({ type: "answer", allow: false });
    expect(transport.sent.at(-1)).toEqual({ type: "answer", task: "t1", id: "c7", allow: false });
    expect(last().phase).toBe("thinking");
  });

  it("sends no allow for a question with a picture until the panel has shown it", () => {
    start();
    transport.deliver({
      type: "confirm",
      task: "t1",
      id: "c2",
      question: "Click in the area?",
      allow: "Allow",
      preview: "data:image/png;base64,iVBORw0KGgo=",
    });
    expect(last().view).toBe("panel");
    controller.handle({ type: "answer", allow: true });
    expect(transport.sent.map((c) => c.type)).toEqual(["drive"]);
    controller.handle({ type: "picture", id: "c2", shown: true });
    // Drawn is not enough: the picture and the question must have been in the panel's visible area too.
    controller.handle({ type: "answer", allow: true });
    expect(transport.sent.map((c) => c.type)).toEqual(["drive"]);
    controller.handle({ type: "seen", id: "c2", part: "picture" });
    controller.handle({ type: "seen", id: "c2", part: "question" });
    controller.handle({ type: "answer", allow: true });
    expect(transport.sent.at(-1)).toEqual({ type: "answer", task: "t1", id: "c2", allow: true });
    // The question opened the panel over the pill: answering it goes back to the pill.
    expect(last().view).toBe("pill");
  });

  it("sends only a skip for a question whose picture could not be shown", () => {
    start();
    transport.deliver({ type: "confirm", task: "t1", id: "c2", question: "Click?", allow: "Allow", preview: "" });
    controller.handle({ type: "answer", allow: true });
    expect(transport.sent.map((c) => c.type)).toEqual(["drive"]);
    controller.handle({ type: "answer", allow: false });
    expect(transport.sent.at(-1)).toEqual({ type: "answer", task: "t1", id: "c2", allow: false });
  });

  it("ignores an answer when nothing was asked", () => {
    start();
    controller.handle({ type: "answer", allow: true });
    expect(transport.sent).toHaveLength(1);
  });

  it("counts elapsed time while a task runs", () => {
    start();
    now = 4_000;
    vi.advanceTimersByTime(1_000);
    expect(last().elapsedMs).toBe(3_000);
  });

  it("moves through guide pointers without telling the agent", () => {
    start("How do I export?", "guide");
    const mark = { type: "guide", task: "t1", total: 2, shape: "circle", x: 1, y: 2, w: 3, h: 4, label: "" } as const;
    transport.deliver({ ...mark, n: 1, title: "First" });
    transport.deliver({ ...mark, n: 2, title: "Second" });
    controller.handle({ type: "guideNext" });
    expect(last().guide?.title).toBe("Second");
    expect(transport.sent).toHaveLength(1);
  });

  it("toggles between closed and open from the hotkey", () => {
    controller.toggle();
    expect(last().phase).toBe("prompt");
    controller.toggle();
    expect(last().phase).toBe("idle");
  });

  it("stops listening and ticking when disposed", () => {
    start();
    controller.dispose();
    const count = shown.length;
    vi.advanceTimersByTime(5_000);
    expect(shown).toHaveLength(count);
  });
});

describe("a page loaded in the middle of a task", () => {
  const step = { dir: "event", type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false };
  const confirm = { dir: "event", type: "confirm", task: "t1", id: "c1", question: "Send it?", allow: "Send" };
  const live = { command: { task: "t1", text: "Export", mode: "act" as const }, elapsedMs: 400, events: [step, confirm, { type: "unknown" }] };

  it("shows the task, its steps and the open question, and Stop and the answer reach that task", () => {
    controller.pickUp(live);
    expect(last()).toMatchObject({ phase: "confirm", request: "Export", runsIn: "act", startedAt: 600, confirm: { id: "c1", question: "Send it?" } });
    expect(last().steps.map((shownStep) => shownStep.title)).toEqual(["Clicking Export"]);
    controller.handle({ type: "answer", allow: false });
    controller.handle({ type: "stop" });
    expect(transport.sent).toEqual([{ type: "answer", task: "t1", id: "c1", allow: false }, { type: "stop", task: "t1" }]);
  });

  it("shows a Background task in its mode, and one that names none in the person's", () => {
    controller.pickUp({ ...live, command: { task: "t1", text: "Export", mode: "act", background: true }, events: [] });
    expect([last().mode, taskMode(last())]).toEqual(["act", "background"]);
    transport.deliver({ type: "stopped", task: "t1" });
    controller.handle({ type: "dismiss" });
    controller.handle({ type: "setMode", mode: "dry" });
    controller.pickUp({ ...live, command: { task: "t2", text: "Now mail it" }, events: [] });
    expect([last().task, taskMode(last())]).toEqual(["t2", "dry"]);
  });
});

describe("settings that could not be read", () => {
  const card = { phase: "failed", message: "Your settings could not be read", cause: "settingsUnread" };
  let untold: string[];
  const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
  beforeEach(() => {
    untold = [];
    controller = new Controller({
      transport,
      render: (state) => shown.push(state),
      clock: () => now,
      newTaskId: () => "t1",
      openPane: () => {},
      preferences: { uiLocale: "en" },
      unreadSettings: async () => untold.shift() ?? null,
    });
  });

  it("are told when asked at the start, and once", async () => {
    untold = ["A copy is kept."];
    await controller.tellUnreadSettings();
    expect(last()).toMatchObject({ ...card, detail: "A copy is kept." });
    controller.handle({ type: "dismiss" });
    await settle();
    expect(last().phase).toBe("idle");
  });

  it("are told as the bar opens, before a task can start", async () => {
    untold = ["Broken by hand."];
    controller.handle({ type: "open" });
    await settle();
    expect(last()).toMatchObject({ ...card, detail: "Broken by hand.", focused: true });
  });

  it.each([
    ["done", { type: "done", task: "t1", summary: "Saved it", steps: 1 }],
    ["failed", { type: "failed", task: "t1", reason: "no", detail: "" }],
  ] as const)("wait for a task that runs, and for its result to be dismissed when it is %s", async (phase, ending) => {
    start();
    await settle();
    untold = ["Broken meanwhile."];
    await controller.tellUnreadSettings();
    expect(last().phase).toBe("thinking");
    expect(untold).toHaveLength(1);
    transport.deliver(ending);
    await settle();
    expect(last()).toMatchObject({ phase });
    expect(last().detail).not.toBe("Broken meanwhile.");
    controller.handle({ type: "dismiss" });
    await settle();
    expect(last()).toMatchObject({ ...card, detail: "Broken meanwhile." });
  });

  it("are told once the notice of a stopped task is dismissed", async () => {
    start();
    await settle();
    untold = ["Broken meanwhile."];
    controller.handle({ type: "stop" });
    controller.handle({ type: "dismiss" });
    await settle();
    expect(last()).toMatchObject(card);
  });

  it("are not lost when a task starts while the core answers", async () => {
    untold = ["Late."];
    controller.handle({ type: "open" });
    start("Export");
    await settle();
    expect(last().phase).toBe("thinking");
    transport.deliver({ type: "done", task: "t1", summary: "ok", steps: 0 });
    controller.handle({ type: "dismiss" });
    await settle();
    expect(last()).toMatchObject({ ...card, detail: "Late." });
  });

  const done = { type: "done", task: "t1", summary: "ok", steps: 1 } as const;
  const dismissed = async (): Promise<OverlayState> => {
    controller.handle({ type: "dismiss" });
    await settle();
    return last();
  };

  it("come back after a task took their place, until they are dismissed", async () => {
    untold = ["Told."];
    await controller.tellUnreadSettings();
    start();
    expect(last().phase).toBe("thinking");
    transport.deliver(done);
    expect(await dismissed()).toMatchObject({ ...card, detail: "Told." });
    expect((await dismissed()).phase).toBe("idle");
    start();
    transport.deliver(done);
    expect((await dismissed()).phase).toBe("idle");
  });

  it.each([
    [{ phase: "done", message: "ok" }, done],
    [{ phase: "failed", message: "no" }, { type: "failed", task: "t1", reason: "no", detail: "" }],
  ] as const)("do not cover a result when a setting is changed while it shows: %o", async (result, ending) => {
    start();
    await settle();
    transport.deliver(ending);
    untold = ["Your last change replaced it."];
    await controller.tellUnreadSettings();
    expect(last()).toMatchObject(result);
    expect(await dismissed()).toMatchObject({ ...card, detail: "Your last change replaced it." });
  });

  it("are asked for as the bar opens, not at each thing done in it", async () => {
    controller.handle({ type: "open" });
    await settle();
    untold = ["Not asked for."];
    controller.handle({ type: "setMode", mode: "dry" });
    controller.handle({ type: "toggleDrawer", drawer: "history" });
    await settle();
    expect(untold).toHaveLength(1);
  });

  it("give way to newer words while they show", async () => {
    untold = ["First."];
    await controller.tellUnreadSettings();
    await controller.tellUnreadSettings();
    expect(last()).toMatchObject({ ...card, detail: "First." });
    untold = ["Second."];
    await controller.tellUnreadSettings();
    expect(last()).toMatchObject({ ...card, detail: "Second." });
  });

  it("change nothing when the core cannot be asked", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    controller = new Controller({ transport, render: (state) => shown.push(state), clock: () => now, newTaskId: () => "t1", openPane: () => {}, unreadSettings: () => Promise.reject(new Error("gone")) });
    await controller.tellUnreadSettings();
    expect(last().phase).toBe("idle");
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });
});

describe("private mode with no app picked", () => {
  const choose = (sharing: Sharing): void => controller.handle({ type: "setPreferences", chosen: { defaultView: "pill", sharing } });

  it("sends nothing to the agent and opens the Privacy pane to pick one", () => {
    choose({ kind: "unpicked" });
    start();
    start("Mail it");
    expect(transport.sent).toEqual([]);
    expect(opened).toEqual(["privacy", "privacy"]);
    expect(last().phase).toBe("failed");
  });

  it("runs once an app is picked", () => {
    choose({ kind: "unpicked" });
    choose({ kind: "app", app: "Mail" });
    start();
    expect(transport.sent).toEqual([{ type: "drive", task: "t1", text: "Export this report", mode: "act" }]);
  });
});

describe("why the helper ended", () => {
  const ends = (reason: string): void => transport.deliver({ type: "helper_ended", reason });

  it("stays HELPER_NOTICE_MS through what the task does, then goes", () => {
    start();
    ends("it ended");
    vi.advanceTimersByTime(HELPER_NOTICE_MS - 1);
    transport.deliver({ type: "failed", task: "t1", reason: "it ended", detail: "" });
    expect(last().notice).toBe("it ended");
    vi.advanceTimersByTime(1);
    expect(last().notice).toBe("");
  });

  it("gives a newer notice with the same words its own full time", () => {
    ends("it ended");
    vi.advanceTimersByTime(3_000);
    ends("another reason");
    ends("it ended");
    vi.advanceTimersByTime(HELPER_NOTICE_MS - 1);
    expect(last().notice).toBe("it ended");
    vi.advanceTimersByTime(1);
    expect(last().notice).toBe("");
  });
});

it("opens History in the bar, not the Settings window", () => {
  controller.handle({ type: "open" });
  controller.handle({ type: "toggleDrawer", drawer: "history" });
  expect(last().drawer).toBe("history");
  expect(opened).toEqual([]);
});

describe("the mode kept for the next start", () => {
  let kept: string[];
  const build = (keepMode: (mode: string) => Promise<void>): void => {
    controller.dispose();
    controller = new Controller({ transport, render: (state) => shown.push(state), clock: () => now, newTaskId: () => "t1", openPane: () => {}, keepMode });
  };
  beforeEach(() => {
    kept = [];
    build(async (mode) => void kept.push(mode));
  });

  it("is the one the person picked, and not one refused while a task runs", () => {
    controller.handle({ type: "setMode", mode: "dry" });
    start();
    for (const mode of ["act", "dry"] as const) controller.handle({ type: "setMode", mode });
    expect([kept, last().mode]).toEqual([["dry"], "dry"]);
  });

  it("stays as it is when Claude sets a mode, or asks for a task in another one", () => {
    controller.handle({ type: "setMode", mode: "background" });
    start("Plan it", "dry");
    controller.handle({ type: "stop" });
    hear({ type: "set_mode", mode: "guide" });
    expect([kept, last().mode]).toEqual([["background"], "guide"]);
  });

  it("is still used now when it could not be saved, which the bar says", async () => {
    build(() => Promise.reject(new Error("The disk is full")));
    controller.handle({ type: "open" });
    controller.handle({ type: "setMode", mode: "dry" });
    await vi.advanceTimersByTimeAsync(0);
    expect([last().mode, last().unsaved]).toEqual(["dry", "The disk is full"]);
    build(async () => {});
    controller.handle({ type: "setMode", mode: "act" });
    await vi.advanceTimersByTimeAsync(0);
    expect(last().unsaved).toBe("");
  });
});
