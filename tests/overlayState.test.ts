import { describe, expect, it } from "vitest";
import {
  canAllow, chosenIn, handsPause, initialState, MODE_BUSY, MODE_LOOSER, modeRefusal, NO_SETUP_GAPS, partsToSee, preferencesIn, reduce, taskMode,
  type OverlayInput, type OverlayState, type Sharing,
} from "../src/core/overlayState";
import type { Mode, OverlayMode } from "../src/core/protocol";
import { wordsFor } from "../src/core/words";

/** In English, so the words here can be read against the ones in the code. */
const START = initialState({ uiLocale: "en" });
const run = (inputs: OverlayInput[], from: OverlayState = START): OverlayState => inputs.reduce(reduce, from);

const drive = (over: Partial<Extract<OverlayInput, { type: "ui/drive" }>> = {}): OverlayInput =>
  ({ type: "ui/drive", task: "t1", text: "Export this report", at: 1_000, asked: "act", ...over });
/** A task that Claude asked for, on the bar. */
const driven = (asked: Mode = "act"): OverlayState => run([drive({ asked })]);

describe("opening and closing the bar", () => {
  it("starts idle in Act mode, in Uzbek", () => {
    expect(initialState()).toMatchObject({ phase: "idle", mode: "act", task: null, uiLocale: "uz" });
  });

  it("opens the panel that says it is ready, and closes it back to idle", () => {
    expect(run([{ type: "ui/open" }])).toMatchObject({ phase: "prompt", view: "panel", focused: true });
    expect(run([{ type: "ui/open" }, { type: "ui/close" }]).phase).toBe("idle");
  });

  it("does not close a running task when the bar is toggled", () => {
    expect(reduce(driven(), { type: "ui/close" }).phase).toBe("thinking");
  });

  it("changes nothing to close a bar that is already on the pill", () => {
    const over = run([{ type: "done", task: "t1", summary: "Saved", steps: 1 }], driven());
    expect(reduce(over, { type: "ui/close" })).toBe(over);
  });
});

describe("running a task", () => {
  it("goes to thinking when Claude asks, and remembers the task", () => {
    expect(driven()).toMatchObject({ phase: "thinking", task: "t1", request: "Export this report", startedAt: 1_000 });
  });

  it("ignores a request with no words", () => {
    expect(run([{ type: "ui/open" }, drive({ text: "   " })]).phase).toBe("prompt");
  });

  it("is taken from every phase in which nothing runs, over what the last one left, and takes no keyboard", () => {
    const rests: OverlayInput[][] = [
      [],
      [{ type: "ui/open" }],
      [drive(), { type: "done", task: "t1", summary: "Saved", steps: 1 }, { type: "ui/open" }],
      [drive(), { type: "failed", task: "t1", reason: "No network", detail: "nothing changed" }],
      [drive(), { type: "ui/stop" }],
    ];
    for (const before of rests) {
      const next = run([...before, drive({ task: "t2", text: "Sort it", at: 9_000 })]);
      expect(next).toMatchObject({
        phase: "thinking", task: "t2", request: "Sort it", startedAt: 9_000, message: "", detail: "", steps: [], fresh: false, view: "pill", focused: false,
      });
    }
  });

  it("is not taken while another task runs", () => {
    const running = driven();
    expect(reduce(running, drive({ task: "t2", text: "Something else" }))).toBe(running);
  });

  it("shows each step while working", () => {
    const state = reduce(driven(), { type: "step", task: "t1", n: 2, title: "Clicking Export", dry: false });
    expect(state).toMatchObject({ phase: "working", step: { n: 2, title: "Clicking Export", dry: false } });
  });

  it("keeps the list of steps in order", () => {
    const state = run(
      [
        { type: "step", task: "t1", n: 1, title: "Reading the window", dry: false },
        { type: "step", task: "t1", n: 2, title: "Clicking Export", dry: false },
      ],
      driven(),
    );
    expect(state.steps.map((s) => s.title)).toEqual(["Reading the window", "Clicking Export"]);
  });

  it("returns to thinking between steps", () => {
    const state = run(
      [
        { type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false },
        { type: "thinking", task: "t1" },
      ],
      driven(),
    );
    expect(state.phase).toBe("thinking");
  });

  it("updates elapsed time on a tick while a task runs", () => {
    expect(reduce(driven(), { type: "ui/tick", at: 8_000 }).elapsedMs).toBe(7_000);
  });

  it("does not count time while idle", () => {
    expect(run([{ type: "ui/tick", at: 8_000 }]).elapsedMs).toBe(0);
  });

  it("finishes with the summary", () => {
    const state = reduce(driven(), { type: "done", task: "t1", summary: "Saved Q3-revenue.pdf to Desktop", steps: 4 });
    expect(state).toMatchObject({ phase: "done", message: "Saved Q3-revenue.pdf to Desktop" });
  });

  it("reports a failure with its reason and detail", () => {
    const state = reduce(driven(), {
      type: "failed",
      task: "t1",
      reason: "Couldn't find Export in Ledger",
      detail: "nothing changed",
    });
    expect(state).toMatchObject({ phase: "failed", message: "Couldn't find Export in Ledger", detail: "nothing changed" });
  });
});

describe("pause, confirm and undo", () => {
  const working = (): OverlayState =>
    reduce(driven(), { type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false });

  it("pauses with the reason", () => {
    const state = reduce(working(), { type: "paused", task: "t1", reason: "You are using the window the agent needs", resumable: true });
    expect(state).toMatchObject({ phase: "paused", message: "You are using the window the agent needs" });
  });

  it("remembers whether the pause can be ended from the bar", () => {
    const ours = reduce(working(), { type: "paused", task: "t1", reason: "Paused", resumable: true });
    const agents = reduce(working(), { type: "paused", task: "t1", reason: "Waiting", resumable: false });
    expect(ours.resumable).toBe(true);
    expect(agents.resumable).toBe(false);
  });

  it("keeps the hold on screen while the call under way finishes, then resumes to where the agent got", () => {
    const held = run(
      [
        { type: "paused", task: "t1", reason: "Paused", resumable: true },
        { type: "thinking", task: "t1" },
        { type: "step", task: "t1", n: 2, title: "Typing 56", dry: false },
      ],
      working(),
    );
    expect(held).toMatchObject({ phase: "paused", message: "Paused", resumeTo: "working", step: { n: 2 } });
    expect(reduce(held, { type: "resumed", task: "t1" }).phase).toBe("working");
    const thinking = run([{ type: "paused", task: "t1", reason: "Paused", resumable: true }, { type: "thinking", task: "t1" }], working());
    expect(thinking).toMatchObject({ phase: "paused", resumeTo: "thinking" });
  });

  it("resumes to the phase it was in", () => {
    const state = run(
      [
        { type: "paused", task: "t1", reason: "r", resumable: true },
        { type: "resumed", task: "t1" },
      ],
      working(),
    );
    expect(state.phase).toBe("working");
  });

  it("asks before a risky action", () => {
    const state = reduce(working(), { type: "confirm", task: "t1", id: "c1", question: "Send this reply to Mara?", allow: "Send" });
    expect(state).toMatchObject({ phase: "confirm", confirm: { id: "c1", question: "Send this reply to Mara?", allow: "Send" } });
  });

  it("goes back to thinking once the question is answered", () => {
    const asked = reduce(working(), { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send" });
    const state = reduce(asked, { type: "ui/answer", allow: true });
    expect(state).toMatchObject({ phase: "thinking", confirm: null });
  });

  it("says what was undone", () => {
    const state = reduce(working(), { type: "undone", task: "t1", summary: "Moved 3 files back to Downloads" });
    expect(state).toMatchObject({ phase: "undone", message: "Moved 3 files back to Downloads" });
  });
});

describe("a question that holds a command", () => {
  const ask: OverlayInput = { type: "confirm", task: "t1", id: "c3", question: 'Run in Terminal: "ls"?', allow: "Run", whole: true };
  const seen: OverlayInput = { type: "ui/partSeen", id: "c3", part: "question" };
  const working = (): OverlayState => reduce(driven(), { type: "step", task: "t1", n: 1, title: "Look", dry: false });

  it("opens the panel and cannot be allowed until all of it was in view there", () => {
    const pill = { ...working(), view: "pill" as const };
    const open = reduce(pill, ask);
    expect(open.view).toBe("panel");
    expect(canAllow(open)).toBe(false);
    expect(reduce(open, { type: "ui/answer", allow: true })).toBe(open);
    const read = reduce(open, seen);
    expect(canAllow(read)).toBe(true);
    expect(reduce(read, { type: "ui/answer", allow: true })).toMatchObject({ confirm: null, view: "pill" });
    expect(reduce(open, { type: "ui/answer", allow: false })).toMatchObject({ confirm: null, view: "pill" });
  });

  it("must be read again after the panel was closed", () => {
    const closed = run([seen, { type: "ui/close" }], reduce(working(), ask));
    expect(canAllow(closed)).toBe(false);
    expect(canAllow(reduce(closed, { type: "ui/open" }))).toBe(false);
  });

  it("leaves a plain question as it was: allowed in the pill", () => {
    const plain = reduce({ ...working(), view: "pill" }, { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send" });
    expect(plain.view).toBe("pill");
    expect(canAllow(plain)).toBe(true);
  });
});

describe("a question's picture", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const working = (): OverlayState =>
    reduce(driven(), { type: "step", task: "t1", n: 1, title: "Watching the window", dry: false });
  const ask = (preview?: unknown): OverlayInput =>
    ({ type: "confirm", task: "t1", id: "c1", question: "Allow clicks in this area?", allow: "Allow", preview }) as OverlayInput;
  const asked = (): OverlayState => reduce(working(), ask(PNG));
  const SEE_ALL: OverlayInput[] = [
    { type: "ui/partSeen", id: "c1", part: "picture" },
    { type: "ui/partSeen", id: "c1", part: "question" },
  ];
  const seeAll = (state: OverlayState): OverlayState => run(SEE_ALL, state);

  it("is kept with the open question", () => {
    expect(asked()).toMatchObject({
      phase: "confirm",
      confirm: { id: "c1", question: "Allow clicks in this area?", allow: "Allow", preview: PNG },
    });
  });

  it("is none when the question comes without one", () => {
    expect(reduce(working(), ask()).confirm).toMatchObject({ question: "Allow clicks in this area?", preview: null });
  });

  it.each([
    ["a wrong prefix", "data:image/gif;base64,R0lGODlhAQABAAAAACw="],
    ["a javascript: URL", "javascript:alert(1)"],
    ["a remote URL", "https://example.com/a.png"],
    ["an SVG", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="],
    ["characters that are not base64", "data:image/png;base64,iVBOR<script>"],
    ["one over the length limit", `data:image/png;base64,${"A".repeat(98_304)}`],
    ["a number", 7],
    ["the parser's mark for one that may not be shown", ""],
    ["null", null],
  ])("drops %s, and asks without any way to allow", (_name, preview) => {
    const state = reduce(working(), ask(preview));
    expect(state).toMatchObject({
      phase: "confirm",
      view: "panel",
      confirm: { question: "Allow clicks in this area?", allow: "Allow", preview: null, picture: "missing" },
    });
    expect(canAllow(state)).toBe(false);
    expect(reduce(state, { type: "ui/answer", allow: true })).toBe(state);
    expect(reduce(state, { type: "ui/answer", allow: false })).toMatchObject({ phase: "thinking", confirm: null });
  });

  it("waits for the panel to show the picture before it can be allowed", () => {
    const state = asked();
    expect(state.confirm?.picture).toBe("pending");
    expect(canAllow(state)).toBe(false);
    expect(reduce(state, { type: "ui/answer", allow: true })).toBe(state);
    const shown = reduce(state, { type: "ui/pictureShown", id: "c1" });
    expect(shown.confirm?.picture).toBe("shown");
    expect(canAllow(shown)).toBe(false);
    const reviewed = seeAll(shown);
    expect(canAllow(reviewed)).toBe(true);
    expect(reduce(reviewed, { type: "ui/answer", allow: true })).toMatchObject({ phase: "thinking", confirm: null });
  });

  it("waits until the picture, the question with its limits and the window's text have each been in view", () => {
    const withText = reduce(working(), { ...(ask(PNG) as object), screen_text: ["Row 3"] } as OverlayInput);
    let state = reduce(withText, { type: "ui/pictureShown", id: "c1" });
    for (const part of ["picture", "question"] as const) {
      state = reduce(state, { type: "ui/partSeen", id: "c1", part });
      expect(canAllow(state)).toBe(false);
    }
    state = reduce(state, { type: "ui/partSeen", id: "c1", part: "screenText" });
    expect(state.confirm?.seen).toEqual(["picture", "question", "screenText"]);
    expect(canAllow(state)).toBe(true);
    // Without text in the area there is no text to see.
    expect(partsToSee(asked().confirm as NonNullable<OverlayState["confirm"]>)).toEqual(["picture", "question"]);
  });

  it("counts a part as seen only for the open question, in the panel, once its picture is drawn", () => {
    const pending = asked();
    expect(reduce(pending, { type: "ui/partSeen", id: "c1", part: "picture" })).toBe(pending);
    const shown = reduce(pending, { type: "ui/pictureShown", id: "c1" });
    expect(reduce(shown, { type: "ui/partSeen", id: "c0", part: "picture" })).toBe(shown);
    const inPill = { ...shown, view: "pill" as const };
    for (const input of [{ type: "ui/partSeen", id: "c1", part: "picture" }, { type: "ui/pictureShown", id: "c1" }] as OverlayInput[]) {
      expect(reduce(inPill, input).confirm).toMatchObject({ picture: "pending", seen: [] });
    }
  });

  it.each<[string, OverlayInput]>([
    ["the panel is collapsed", { type: "ui/close" }],
    ["a pause interrupts the question", { type: "paused", task: "t1", reason: "You are using the mouse", resumable: true }],
  ])("goes back to pending, with nothing seen, when %s, and must be drawn and seen again", (_name, input) => {
    const reviewed = seeAll(reduce(asked(), { type: "ui/pictureShown", id: "c1" }));
    const dropped = reduce(reviewed, input);
    expect(dropped.confirm).toMatchObject({ picture: "pending", seen: [] });
    expect(canAllow(dropped)).toBe(false);
    const back = reduce(dropped, input.type === "ui/close" ? { type: "ui/open" } : { type: "resumed", task: "t1" });
    expect(back).toMatchObject({ phase: "confirm", view: "panel", confirm: { picture: "pending", seen: [] } });
    expect(canAllow(back)).toBe(false);
    expect(canAllow(seeAll(reduce(back, { type: "ui/pictureShown", id: "c1" })))).toBe(true);
  });

  it("stays missing when the panel is collapsed and opened again", () => {
    const failed = reduce(asked(), { type: "ui/pictureFailed", id: "c1" });
    const again = run([{ type: "ui/close" }, { type: "ui/open" }, { type: "ui/pictureShown", id: "c1" }], failed);
    expect(again.confirm?.picture).toBe("missing");
  });

  it.each<[string, Record<string, unknown>]>([
    ["screen text of 9 lines", { screen_text: Array.from({ length: 9 }, () => "a") }],
    ["a screen text line of 81 characters", { screen_text: ["x".repeat(81)] }],
    ["screen text that is not a list", { screen_text: "Row 3" }],
    ["a target of 201 characters", { target: "y".repeat(201) }],
  ])("treats %s as a picture that cannot be shown, never as no text", (_name, extra) => {
    for (const preview of [PNG, undefined]) {
      const state = reduce(working(), { ...(ask(preview) as object), ...extra } as OverlayInput);
      expect(state.confirm).toMatchObject({ picture: "missing", preview: null });
      expect(canAllow(state)).toBe(false);
      expect(reduce(state, { type: "ui/pictureShown", id: "c1" }).confirm?.picture).toBe("missing");
    }
  });

  it.each<[string, OverlayInput[]]>([
    ["it is allowed", [{ type: "ui/pictureShown", id: "c1" }, ...SEE_ALL, { type: "ui/answer", allow: true }]],
    ["it is skipped", [{ type: "ui/answer", allow: false }]],
    ["the agent moves on without an answer", [{ type: "thinking", task: "t1" }]],
    ["the task fails", [{ type: "failed", task: "t1", reason: "The window closed", detail: "" }]],
  ])("goes back to the pill the person had once %s", (_name, inputs) => {
    expect(asked().view).toBe("panel");
    expect(run(inputs, asked()).view).toBe("pill");
  });

  it("stays in the panel after it is answered when the panel was open before, or the person chose it since", () => {
    const opened = reduce(working(), { type: "ui/open" });
    expect(reduce(reduce(opened, ask(PNG)), { type: "ui/answer", allow: false }).view).toBe("panel");
    const chosen = run([{ type: "ui/close" }, { type: "ui/open" }, { type: "ui/answer", allow: false }], asked());
    expect(chosen.view).toBe("panel");
    const collapsed = run([{ type: "ui/close" }, { type: "ui/answer", allow: false }], asked());
    expect(collapsed.view).toBe("pill");
  });

  it("goes back to the pill after a second question that follows the first in the panel", () => {
    const second = { ...(ask(PNG) as object), id: "c2" } as OverlayInput;
    expect(run([second, { type: "ui/answer", allow: false }], asked()).view).toBe("pill");
  });

  it("cannot be allowed once its picture failed, even if a late load says shown", () => {
    const failed = reduce(asked(), { type: "ui/pictureFailed", id: "c1" });
    expect(failed.confirm?.picture).toBe("missing");
    expect(canAllow(failed)).toBe(false);
    expect(reduce(failed, { type: "ui/pictureShown", id: "c1" })).toBe(failed);
    // A picture that was shown and then fails is missing too.
    const shown = reduce(asked(), { type: "ui/pictureShown", id: "c1" });
    expect(reduce(shown, { type: "ui/pictureFailed", id: "c1" }).confirm?.picture).toBe("missing");
  });

  it("takes word of a picture only for the question that is open", () => {
    const state = asked();
    expect(reduce(state, { type: "ui/pictureShown", id: "c0" })).toBe(state);
    const plain = reduce(working(), ask());
    expect(reduce(plain, { type: "ui/pictureFailed", id: "c1" })).toBe(plain);
  });

  it("opens the panel for a question with a picture, and leaves the view alone for one without", () => {
    expect(working().view).toBe("pill");
    expect(asked().view).toBe("panel");
    expect(reduce(working(), ask()).view).toBe("pill");
    expect(canAllow(reduce(working(), ask()))).toBe(true);
  });

  it("keeps the screen text and the target only when they keep to their limits", () => {
    const withParts = (screen_text: unknown, target: unknown): OverlayInput =>
      ({ ...(ask(PNG) as object), screen_text, target }) as OverlayInput;
    expect(reduce(working(), withParts(["Row 3", "Paid"], "the lit cell")).confirm).toMatchObject({
      screenText: ["Row 3", "Paid"],
      target: "the lit cell",
    });
    expect(reduce(working(), withParts(["x".repeat(81)], "y".repeat(201))).confirm).toMatchObject({
      screenText: [],
      target: null,
    });
  });

  it.each<[string, OverlayInput]>([
    ["the question is answered", { type: "ui/answer", allow: false }],
    ["the task is stopped from the bar", { type: "ui/stop" }],
    ["the task is stopped", { type: "stopped", task: "t1" }],
    ["the task is done", { type: "done", task: "t1", summary: "Clicked it", steps: 2 }],
    ["the task fails", { type: "failed", task: "t1", reason: "The window closed", detail: "" }],
    ["the agent moves on without an answer", { type: "thinking", task: "t1" }],
    ["a step comes", { type: "step", task: "t1", n: 2, title: "Clicking", dry: false }],
    ["an undo comes", { type: "undone", task: "t1", summary: "Undid it" }],
  ])("is let go when %s", (_name, input) => {
    const state = reduce(asked(), input);
    expect(state.confirm).toBeNull();
    expect(JSON.stringify(state)).not.toContain("base64");
  });

  it("stays while a pause interrupts the question, and the question comes back with it", () => {
    const paused = reduce(asked(), { type: "paused", task: "t1", reason: "You are using the mouse", resumable: true });
    expect(paused.confirm?.preview).toBe(PNG);
    const resumed = reduce(paused, { type: "resumed", task: "t1" });
    expect(resumed).toMatchObject({ phase: "confirm", confirm: { preview: PNG } });
  });

  it("is let go when the task moves on after a pause", () => {
    const paused = reduce(asked(), { type: "paused", task: "t1", reason: "You are using the mouse", resumable: true });
    const moved = run([{ type: "resumed", task: "t1" }, { type: "thinking", task: "t1" }], paused);
    expect(moved.confirm).toBeNull();
  });
});

describe("guide mode", () => {
  const mark = (n: number, title: string) =>
    ({ type: "guide", task: "t1", n, total: 2, title, shape: "circle", x: 1088, y: 295, w: 116, h: 56, label: `${n}` }) as const;
  const guided = (): OverlayState =>
    run([mark(1, "Click Export, top right"), mark(2, "Then choose PDF")], driven("guide"));

  it("shows the first pointer and its position in the sequence", () => {
    expect(guided()).toMatchObject({ phase: "guiding", guide: { n: 1, total: 2, title: "Click Export, top right", x: 1088 } });
  });

  it("moves to the next pointer when asked", () => {
    expect(reduce(guided(), { type: "ui/guideNext" }).guide?.title).toBe("Then choose PDF");
  });

  it("keeps the pointers on screen when the agent has finished explaining", () => {
    const state = reduce(guided(), { type: "done", task: "t1", summary: "That's how you export", steps: 0 });
    expect(state).toMatchObject({ phase: "guiding", message: "That's how you export" });
  });

  it("waits for the next pointer when Next is pressed before it arrives", () => {
    const first = run([mark(1, "Click Export, top right")], driven("guide"));
    expect(reduce(first, { type: "ui/guideNext" })).toMatchObject({ phase: "guiding", guide: { n: 1 } });
  });

  it("waits while the agent may still add steps of an unknown count", () => {
    const live = { ...mark(1, "Click Export"), total: 0 };
    const first = run([live], driven("guide"));
    expect(reduce(first, { type: "ui/guideNext" }).phase).toBe("guiding");
  });

  it("finishes after the last pointer", () => {
    const state = run([{ type: "ui/guideNext" }, { type: "ui/guideNext" }], guided());
    expect(state).toMatchObject({ phase: "done", guide: null });
  });

  it("uses the agent's summary when it finishes", () => {
    const state = run(
      [{ type: "done", task: "t1", summary: "That's how you export", steps: 0 }, { type: "ui/guideNext" }, { type: "ui/guideNext" }],
      guided(),
    );
    expect(state.message).toBe("That's how you export");
  });

  it("says the guide is finished when the agent gave no summary", () => {
    expect(run([{ type: "ui/guideNext" }, { type: "ui/guideNext" }], guided()).message).toBe("Guide finished");
  });

  // The real agent keeps looking and thinking after it shows a spot; the spot must stay on screen.
  it("keeps showing the guide while the agent thinks and looks after it", () => {
    const state = run(
      [
        mark(1, "Click Export, top right"),
        { type: "thinking", task: "t1" },
        { type: "step", task: "t1", n: 2, title: "Check the spot", dry: false },
        { type: "done", task: "t1", summary: "That's how you export", steps: 2 },
      ],
      driven("guide"),
    );
    expect(state).toMatchObject({ phase: "guiding", message: "That's how you export", guide: { title: "Click Export, top right" } });
  });

  it("still follows the agent's steps while a guide is shown", () => {
    const state = run(
      [mark(1, "Click Export, top right"), { type: "step", task: "t1", n: 2, title: "Check the spot", dry: false }],
      driven("guide"),
    );
    expect(state.steps.map((step) => step.title)).toContain("Check the spot");
  });

  it("can still pause or ask while a guide is shown", () => {
    const paused = run([mark(1, "Click Export, top right"), { type: "paused", task: "t1", reason: "Paused", resumable: true }], driven("guide"));
    expect(paused.phase).toBe("paused");
    expect(reduce(paused, { type: "resumed", task: "t1" }).phase).toBe("guiding");
  });
});

it("starts the next guide at its first pointer", () => {
  const mark = (n: number) => ({ type: "guide", task: "t1", n, total: 2, title: `Click ${n}`, shape: "circle", x: 0, y: 0, w: 1, h: 1, label: "" }) as const;
  const over = run([mark(1), mark(2), { type: "ui/guideNext" }, { type: "ui/guideNext" }], driven("guide"));
  expect(over).toMatchObject({ phase: "done", fresh: true, guides: [], guideIndex: 0 });
});

it("goes by the pause setting its task began with: a change counts from the next one", () => {
  const chosen = { sharing: { kind: "all" }, defaultView: "pill", pauseOnInput: false } as const;
  const changed = reduce(driven(), { type: "ui/setPreferences", chosen });
  expect([handsPause(initialState()), handsPause(driven()), handsPause(changed)]).toEqual([true, true, true]);
  const next = run([{ type: "done", task: "t1", summary: "ok", steps: 1 }, drive({ task: "t2" })], changed);
  expect(handsPause(next)).toBe(false);
  const again = reduce(initialState({ pauseOnInput: false }), { type: "ui/pickUp", task: "t1", text: "Export", at: 0 });
  expect(handsPause(again)).toBe(false);
});

it("says that your hands pause only a task in Act, and never the demo", () => {
  const byMode = (mode: OverlayMode): boolean => handsPause(run([drive()], initialState({ mode })));
  expect((["act", "background", "dry", "guide"] as const).map(byMode)).toEqual([true, false, false, false]);
  expect(handsPause(run([drive()], initialState({ demoForced: true })))).toBe(false);
});

describe("stopping", () => {
  const done = (): OverlayState => reduce(driven(), { type: "done", task: "t1", summary: "ok", steps: 1 });

  it("says it stopped, forgets the task, and goes away once it settles", () => {
    const stopped = reduce(driven(), { type: "ui/stop" });
    expect(stopped).toMatchObject({ phase: "stopped", message: "Stopped", fresh: true, task: null, view: "pill", focused: false });
    expect(reduce(stopped, { type: "ui/settle" }).phase).toBe("idle");
    expect(reduce(stopped, { type: "ui/dismiss" }).phase).toBe("idle");
  });

  it("keeps its notice when something says stop again, as Claude may", () => {
    const stopped = reduce(driven(), { type: "ui/stop" });
    expect(reduce(stopped, { type: "ui/stop" })).toBe(stopped);
  });

  it("closes at once when there is nothing running to stop", () => {
    expect(reduce(done(), { type: "ui/stop" }).phase).toBe("idle");
  });

  it("gives the panel that says it is ready when the bar is opened over a stopped task's notice", () => {
    const opened = run([{ type: "ui/stop" }, { type: "ui/open" }], driven());
    expect(opened).toMatchObject({ phase: "prompt", view: "panel", focused: true, task: null, request: "" });
  });

  it("ignores late events from a stopped task", () => {
    const stopped = reduce(driven(), { type: "ui/stop" });
    expect(reduce(stopped, { type: "step", task: "t1", n: 3, title: "Saving", dry: false }).phase).toBe("stopped");
    const next = reduce(stopped, drive({ task: "t2" }));
    expect(reduce(next, { type: "stopped", task: "t1" })).toBe(next);
  });

  it("ignores events from a different task", () => {
    expect(reduce(driven(), { type: "done", task: "old", summary: "stale", steps: 1 }).phase).toBe("thinking");
  });

  it("says so when the agent reports the task stopped", () => {
    expect(reduce(driven(), { type: "stopped", task: "t1" })).toMatchObject({ phase: "stopped", fresh: true });
  });

  it("shows a finished or failed task fresh until it settles, then keeps it", () => {
    expect(done()).toMatchObject({ phase: "done", fresh: true });
    expect(reduce(done(), { type: "ui/settle" })).toMatchObject({ phase: "done", fresh: false, message: "ok" });
    const failed = reduce(driven(), { type: "failed", task: "t1", reason: "No network", detail: "" });
    expect(reduce(failed, { type: "ui/settle" })).toMatchObject({ phase: "failed", fresh: false, message: "No network" });
    expect(reduce(driven(), { type: "ui/settle" }).phase).toBe("thinking");
  });

  it("dismisses a finished task back to idle", () => {
    expect(reduce(done(), { type: "ui/dismiss" })).toMatchObject({ phase: "idle", task: null });
  });
});

describe("modes", () => {
  it("are the person's to change while no task runs", () => {
    expect(run([{ type: "ui/open" }, { type: "ui/setMode", mode: "dry" }]).mode).toBe("dry");
    expect(reduce(driven(), { type: "ui/setMode", mode: "guide" }).mode).toBe("act");
  });

  it("the person's mode limits what Claude asks for: a task never clicks in Dry run or Guide", () => {
    const runs = (mode: OverlayMode, asked: Mode): OverlayMode => taskMode(run([drive({ asked })], initialState({ mode })));
    expect((["act", "background", "dry", "guide"] as const).map((mode) => runs(mode, "act"))).toEqual(["act", "background", "dry", "guide"]);
    for (const mode of ["act", "background", "dry", "guide"] as const) {
      expect(runs(mode, "dry")).toBe("dry");
      expect(runs(mode, "guide")).toBe("guide");
    }
  });

  it("the mode of a task leaves the person's own as it was", () => {
    const planned = driven("dry");
    expect([planned.mode, taskMode(planned)]).toEqual(["act", "dry"]);
    const over = run([{ type: "done", task: "t1", summary: "ok", steps: 1 }, { type: "ui/dismiss" }], planned);
    expect([over.mode, taskMode(over)]).toEqual(["act", "act"]);
  });

  it("Claude may make the person's mode one that clicks nothing, never one that clicks", () => {
    const set = (from: OverlayMode, mode: Mode): OverlayMode => reduce(initialState({ mode: from }), { type: "ui/agentSetsMode", mode }).mode;
    expect([set("act", "dry"), set("background", "guide"), set("dry", "guide")]).toEqual(["dry", "guide", "guide"]);
    expect([set("dry", "act"), set("guide", "act"), set("background", "act")]).toEqual(["dry", "guide", "background"]);
    expect(modeRefusal(initialState({ mode: "dry" }), "act")).toBe(MODE_LOOSER);
    expect(modeRefusal(initialState({ mode: "background" }), "act")).toBeNull();
    expect(modeRefusal(driven(), "dry")).toBe(MODE_BUSY);
    expect(reduce(driven(), { type: "ui/agentSetsMode", mode: "dry" }).mode).toBe("act");
  });
});

describe("two views: the pill and the panel", () => {
  const done = (): OverlayState => reduce(driven(), { type: "done", task: "t1", summary: "Saved it", steps: 1 });

  it("goes to the pill once a task comes, or to the panel when that is the chosen view, without the keyboard", () => {
    expect(run([{ type: "ui/open" }, drive()])).toMatchObject({ view: "pill", focused: false });
    expect(run([{ type: "ui/open" }, drive()], initialState({ defaultView: "panel" }))).toMatchObject({ view: "panel", focused: false });
  });

  it("expands a running task into the panel and takes the keyboard when opened", () => {
    expect(reduce(driven(), { type: "ui/open" })).toMatchObject({ phase: "thinking", view: "panel", focused: true });
  });

  it("collapses the panel back to the pill on close, keeping the task", () => {
    const panel = reduce(driven(), { type: "ui/open" });
    expect(reduce(panel, { type: "ui/close" })).toMatchObject({ phase: "thinking", task: "t1", view: "pill", focused: false });
  });

  it("keeps the answer on screen when a finished task is opened", () => {
    expect(reduce(done(), { type: "ui/open" })).toMatchObject({ phase: "done", message: "Saved it", view: "panel", focused: true });
  });

  it("changes the chosen view from settings", () => {
    const chosen = { defaultView: "panel", sharing: { kind: "all" } } as const;
    expect(reduce(initialState(), { type: "ui/setPreferences", chosen }).defaultView).toBe("panel");
  });
});

describe("a task that ran before the page was loaded", () => {
  const pickUp = { type: "ui/pickUp", task: "t1", text: "Export", at: 1_000, mode: "background" } as const;

  it("runs on the bar as it did, without taking the keyboard", () => {
    const shown = reduce(initialState({ defaultView: "panel", sharing: { kind: "app", app: "Mail" } }), pickUp);
    expect(shown).toMatchObject({ phase: "thinking", task: "t1", request: "Export", mode: "act", runsIn: "background", startedAt: 1_000 });
    expect(shown).toMatchObject({ shared: "Mail", focused: false, view: "panel" });
    expect(reduce(shown, { type: "step", task: "t1", n: 1, title: "Clicking Export", dry: false }).phase).toBe("working");
  });

  it("is shown while Private mode has no app picked, in the person's mode when it names none", () => {
    const { mode: _none, ...unnamed } = pickUp;
    const shown = reduce(initialState({ mode: "dry", sharing: { kind: "unpicked" } }), unnamed);
    expect(shown).toMatchObject({ phase: "thinking", runsIn: "dry", shared: null });
  });

  it("does not replace a task the page knows", () => {
    const running = driven();
    expect(reduce(running, { ...pickUp, task: "t2" })).toBe(running);
  });
});

describe("private mode", () => {
  const mail: Sharing = { kind: "app", app: "Mail" };
  const ask = drive({ text: "Reply to Dana" });

  it("starts a task in the shared app and remembers which app that task shares", () => {
    expect(reduce(initialState({ sharing: mail }), ask)).toMatchObject({ phase: "thinking", task: "t1", shared: "Mail" });
  });

  it.each(["uz", "en"] as const)("does not start a task until an app is picked, and says how to pick one (%s)", (uiLocale) => {
    const blocked = reduce(initialState({ sharing: { kind: "unpicked" }, uiLocale }), ask);
    expect(blocked).toMatchObject({ phase: "failed", task: null, request: "Reply to Dana", shared: null, cause: "pickApp" });
    expect(blocked.message).toBe(wordsFor(uiLocale).pickApp);
    expect(blocked.detail).toBe(wordsFor(uiLocale).pickAppDetail);
  });

  describe("because the settings could not be read", () => {
    const unread = { type: "ui/settingsUnread", detail: "Private mode is on. A copy is kept." } as const;

    it("says so in the panel until it is dismissed, without taking the keyboard", () => {
      const told = reduce(initialState({ sharing: { kind: "unpicked" }, uiLocale: "en" }), unread);
      const said = { phase: "failed", message: "Your settings could not be read", detail: unread.detail, cause: "settingsUnread" };
      expect(told).toMatchObject({ ...said, view: "panel", focused: false, sharing: { kind: "unpicked" } });
      expect(reduce(told, { type: "ui/settle" })).toMatchObject(said);
      expect(reduce(told, { type: "ui/dismiss" }).phase).toBe("idle");
      expect(reduce(told, ask)).toMatchObject({ message: "Pick the app to share", cause: "pickApp" });
    });

    it("leaves the keyboard where the person had it", () => {
      expect(run([{ type: "ui/open" }, unread])).toMatchObject({ phase: "failed", focused: true });
    });
  });

  it("keeps the app a task shares when the setting changes while it runs", () => {
    const chosen = { defaultView: "pill", sharing: { kind: "all" } } as const;
    const running = run([ask, { type: "ui/setPreferences", chosen }], initialState({ sharing: mail }));
    expect(running.shared).toBe("Mail");
    expect(run([{ type: "ui/stop" }, ask], running).shared).toBeNull();
  });
});

describe("preferences from settings", () => {
  const stored = { defaultView: "panel", privateMode: true, privateApp: "Mail", pauseOnInput: false, uiLanguage: "en", mcpEnabled: false, mode: "dry" } as const;

  it("start the bar as it was left, or with its own defaults when there are none", () => {
    expect(preferencesIn(stored)).toEqual({
      mode: "dry", defaultView: "panel", sharing: { kind: "app", app: "Mail" }, pauseOnInput: false, claudeAllowed: false, uiLocale: "en",
    });
    expect(preferencesIn(null)).toEqual({});
    expect(initialState(preferencesIn(stored))).toMatchObject({ mode: "dry", view: "panel" });
  });

  it("read Private mode: off shares every app, on with no pick shares none yet", () => {
    const sharing = (privateMode: boolean, privateApp: string | null): Sharing => chosenIn({ ...stored, privateMode, privateApp }).sharing;
    expect(sharing(false, "Mail")).toEqual({ kind: "all" });
    expect(sharing(true, null)).toEqual({ kind: "unpicked" });
    expect(sharing(true, "")).toEqual({ kind: "unpicked" });
    expect(sharing(true, "Mail")).toEqual({ kind: "app", app: "Mail" });
  });

  it("stay, with the demo, the language and the missing permissions, once a task is over", () => {
    const setupGaps = { accessibility: true, screen: false };
    const kept = { demoForced: true, pauseOnInput: false, uiLocale: "en", mode: "background" } as const;
    const over = run([{ type: "ui/setupGaps", gaps: setupGaps }, drive(), { type: "ui/stop" }, { type: "ui/settle" }], initialState(kept));
    expect(over).toMatchObject({ phase: "idle", ...kept, setupGaps });
    expect(initialState().setupGaps).toEqual(NO_SETUP_GAPS);
  });
});

describe("an area agreement, while the bar lets clicks through", () => {
  const busy: OverlayInput = { type: "hands", task: "t1", state: "busy", agreement: "a1", until_ms: 0 };
  const free: OverlayInput = { type: "hands", task: "t1", state: "free", agreement: "a1" };
  const working = (): OverlayState =>
    run([{ type: "step", task: "t1", n: 1, title: "Clicking", dry: false }, { type: "ui/open" }], driven());

  it("collapses to the pill, lets go of the keyboard and marks the agreement", () => {
    const state = reduce(working(), busy);
    expect(state).toMatchObject({ hands: "a1", view: "pill", focused: false, phase: "working" });
  });

  it("does not open over the area while it holds", () => {
    const state = run([busy, { type: "ui/open" }], working());
    expect(state.view).toBe("pill");
  });

  it("ends on free for the same agreement only", () => {
    const state = run([busy, { ...free, agreement: "a2" }], working());
    expect(state.hands).toBe("a1");
    expect(reduce(state, free).hands).toBeNull();
  });

  it("ignores busy for another task or once the task is over", () => {
    expect(reduce(working(), { ...busy, task: "t2" }).hands).toBeNull();
    expect(reduce(initialState(), busy).hands).toBeNull();
  });

  it("never holds over a question", () => {
    const asked = reduce(working(), { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send" });
    expect(reduce(asked, busy)).toBe(asked);
  });

  it("clears before a question is shown, so its buttons can be clicked", () => {
    const state = run([busy, { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send" }], working());
    expect(state).toMatchObject({ hands: null, phase: "confirm" });
  });

  it.each<OverlayInput>([
    { type: "failed", task: "t1", reason: "r", detail: "d" },
    { type: "done", task: "t1", summary: "s", steps: 1 },
    { type: "stopped", task: "t1" },
    { type: "paused", task: "t1", reason: "You moved the mouse", resumable: true },
  ])("clears on $type", (event) => {
    expect(run([busy, event], working()).hands).toBeNull();
  });

  it("clears when the person stops or starts again", () => {
    expect(run([busy, { type: "ui/stop" }], working()).hands).toBeNull();
  });

  it("keeps the core's notice when the bar could not be made clickable again", () => {
    const state = run([busy, { ...free, notice: "Dastyor could not be made clickable again" }], working());
    expect(state).toMatchObject({ hands: null, handsNotice: "Dastyor could not be made clickable again" });
  });
});

describe("why the helper ended", () => {
  const reason = "The last task did not end, so Dastyor ended its helper";
  const ended: OverlayInput = { type: "helper_ended", reason };

  it("is said over whatever is on the bar, and stays through what comes after it", () => {
    expect(run([ended]).notice).toBe(reason);
    expect(run([ended, { type: "failed", task: "t1", reason: "The helper stopped", detail: "" }], driven())).toMatchObject({ phase: "failed", notice: reason });
    expect(run([ended, { type: "ui/stop" }, { type: "ui/settle" }], driven())).toMatchObject({ phase: "idle", notice: reason });
  });

  it("goes when its own time is over, not an older one's", () => {
    const newer = run([ended, { type: "helper_ended", reason: "Another reason" }]);
    expect(reduce(newer, { type: "ui/noticeExpired", text: reason }).notice).toBe("Another reason");
    expect(reduce(newer, { type: "ui/noticeExpired", text: "Another reason" }).notice).toBe("");
  });
});

describe("the drawers", () => {
  const toggle = (drawer: "history"): OverlayInput => ({ type: "ui/toggleDrawer", drawer });
  const started: OverlayInput[] = [{ type: "ui/open" }, drive()];
  const ask: OverlayInput = { type: "confirm", task: "t1", id: "c1", question: "Send?", allow: "Send" };

  it("open and close from the same button", () => {
    const open = run([{ type: "ui/open" }, toggle("history")]);
    expect(open.drawer).toBe("history");
    expect(reduce(open, toggle("history")).drawer).toBeNull();
  });

  it("do not open where no panel shows them", () => {
    expect(run([toggle("history")]).drawer).toBeNull();
    expect(reduce(initialState({ defaultView: "panel" }), toggle("history")).drawer).toBeNull();
    expect(run([...started, toggle("history")]).drawer).toBeNull();
  });

  it("close when a task starts, the panel closes, or a question comes, and stay closed over the question", () => {
    expect(run([{ type: "ui/open" }, toggle("history"), ...started.slice(1)]).drawer).toBeNull();
    const running = run([...started, { type: "ui/open" }, toggle("history")]);
    expect(running.drawer).toBe("history");
    expect(reduce(running, { type: "ui/close" }).drawer).toBeNull();
    const asked = reduce(running, ask);
    expect(asked.drawer).toBeNull();
    expect(reduce(asked, toggle("history")).drawer).toBeNull();
  });

  it("close when a pause over a question ends", () => {
    const paused = run([...started, { type: "ui/open" }, ask, { type: "paused", task: "t1", reason: "Paused", resumable: true }, toggle("history")]);
    expect(paused.drawer).toBe("history");
    const back = reduce(paused, { type: "resumed", task: "t1" });
    expect([back.phase, back.drawer]).toEqual(["confirm", null]);
  });
});
