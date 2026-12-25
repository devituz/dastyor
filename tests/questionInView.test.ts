import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState, reduce, type OverlayInput, type OverlayState } from "../src/core/overlayState";
import { routeShortcut } from "../src/core/shortcutRouter";
import { NO_KEY_LABELS } from "../src/core/shortcuts";
import { createView, SEEN_AFTER_MS, type Seeing } from "../src/ui/view";

const css = readFileSync(resolve(__dirname, "../src/styles/glass.css"), "utf8");
const AREA = 300;
const PINNED = 40;

const working: OverlayInput[] = [
  { type: "ui/drive", task: "t1", text: "Send the totals", at: 0, asked: "act" },
  { type: "step", task: "t1", n: 1, title: "Opening Mail", dry: false },
];
const question: OverlayInput = { type: "confirm", task: "t1", id: "c1", question: "Send them to Ana?", allow: "Send" };
const failure: OverlayInput = { type: "failed", task: "t1", reason: "Mail did not answer", detail: "nothing was sent" };

let root: HTMLElement;
let current: OverlayState;
let draw: (state: OverlayState) => void;
let queued: (() => void)[];
let timers: { at: number; run: () => void }[];
let now: number;
/** Where the question or the failure is in the panel's content; the content's other parts are above it. */
let block: { top: number; height: number };

const part = (selector: string): HTMLElement => root.querySelector(selector) as HTMLElement;
const body = (): HTMLElement => part("[data-part=panel-body]");
const shownBlock = (): HTMLElement => part(current.phase === "failed" ? ".result" : "[data-part=ask]");

/** The panel's scroll area is 300 px tall; a question's text ends 50 px before its block, and 40 px of buttons are pinned. */
function edges(node: Element): { top: number; bottom: number } {
  const top = 100 + block.top - body().scrollTop;
  if (node === body()) return { top: 100, bottom: 100 + AREA };
  if (node === part("[data-part=ask-foot]")) return { top: 100 + AREA - PINNED, bottom: 100 + AREA };
  if (node === shownBlock()) return { top, bottom: top + block.height };
  return node === part("[data-part=question]") ? { top, bottom: top + block.height - 50 } : { top: 0, bottom: 0 };
}

const seeing: Seeing = {
  edges,
  later: (run) => void queued.push(run),
  now: () => now,
  after: (ms, run) => void timers.push({ at: now + ms, run }),
};

/** The page is laid out, scroll events come, and `ms` pass. */
function pass(ms: number): void {
  queued.splice(0).forEach((run) => run());
  body().dispatchEvent(new Event("scroll"));
  now += ms;
  const due = timers.filter(({ at }) => at <= now);
  timers = timers.filter(({ at }) => at > now);
  due.forEach(({ run }) => run());
}

function handle(...inputs: OverlayInput[]): void {
  for (const input of inputs) current = reduce(current, input);
  draw(current);
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById("root") as HTMLElement;
  [queued, timers, now] = [[], [], 10_000];
  current = initialState({ uiLocale: "en" });
  draw = createView(
    root,
    (intent) => {
      if (intent.type === "seen") handle({ type: "ui/partSeen", id: intent.id, part: intent.part });
      if (intent.type === "tallQuestion") handle({ type: "ui/tallQuestion", id: intent.id });
    },
    () => NO_KEY_LABELS,
    async () => [],
    seeing,
  );
});

const allowKey = (): unknown => routeShortcut("allow", current);
const ALLOWS = { type: "answer", allow: true };

describe("a question under a long answer in the panel", () => {
  beforeEach(() => {
    block = { top: 800, height: 120 };
    handle(...working, { type: "ui/open" }, question);
  });

  it("is brought into view with its buttons", () => {
    pass(0);
    expect(body().scrollTop).toBe(800 + 120 - AREA);
  });

  it("cannot be allowed by its key or its button until it has been in view for half a second", () => {
    const send = (): HTMLButtonElement => [...part("[data-part=ask-foot]").querySelectorAll("button")].find((each) => each.textContent === "Send") as HTMLButtonElement;
    expect([allowKey(), send().disabled]).toEqual([null, true]);
    pass(SEEN_AFTER_MS - 1);
    expect([allowKey(), send().disabled]).toEqual([null, true]);
    pass(1);
    expect([allowKey(), send().disabled]).toEqual([ALLOWS, false]);
  });

  it("stays where the person scrolls to, while the clock ticks", () => {
    pass(0);
    body().scrollTop = 40;
    handle({ type: "ui/tick", at: 5_000 });
    pass(SEEN_AFTER_MS);
    expect(body().scrollTop).toBe(40);
    expect(allowKey()).toBeNull();
  });

  it("is brought back after a pause, and after the pill, where it must be seen again", () => {
    pass(SEEN_AFTER_MS);
    body().scrollTop = 0;
    handle({ type: "paused", task: "t1", reason: "Paused", resumable: true });
    handle({ type: "resumed", task: "t1" });
    pass(0);
    expect(body().scrollTop).toBe(620);
    const left = body();
    handle({ type: "ui/close" });
    expect(allowKey()).toEqual(ALLOWS); // the pill shows the whole question
    left.scrollTop = 0; // as a browser does with what leaves the page
    handle({ type: "ui/open" });
    expect(allowKey()).toBeNull();
    pass(0);
    expect(body().scrollTop).toBe(620);
  });
});

describe("a question's place in the panel", () => {
  const openAt = (at: typeof block, scrolled: number): number => {
    block = at;
    handle(...working, { type: "ui/open" });
    body().scrollTop = scrolled;
    handle(question);
    pass(0);
    return body().scrollTop;
  };

  it("is left alone when the whole of it is in view", () => {
    expect(openAt({ top: 100, height: 120 }, 10)).toBe(10);
  });

  it("is brought up from the lower edge, no further than its buttons need", () => {
    expect(openAt({ top: 250, height: 120 }, 0)).toBe(70);
  });

  it("does not move the panel once the question has gone", () => {
    block = { top: 800, height: 120 };
    handle(...working, { type: "ui/open" });
    body().scrollTop = 597;
    handle(question);
    handle({ type: "ui/answer", allow: false });
    pass(0);
    expect(body().scrollTop).toBe(597);
  });

  it("is scrolled up to when the person is further down", () => {
    expect(openAt({ top: 100, height: 120 }, 400)).toBe(100);
  });

  it("starts at its first line when it is taller than the panel, and says how to read the rest", () => {
    expect(openAt({ top: 800, height: 900 }, 0)).toBe(800);
    Object.defineProperty(body(), "scrollHeight", { value: 1700, configurable: true });
    pass(SEEN_AFTER_MS);
    expect(allowKey()).toBeNull();
    expect(part("[data-part=scroll-hint]").textContent).toContain("Scroll to the end to turn on Send.");
    const end = 800 + 900 - (AREA - PINNED);
    const scrollTo = (top: number): void => {
      body().scrollTop = top;
      pass(SEEN_AFTER_MS);
      pass(SEEN_AFTER_MS);
    };
    scrollTo(end);
    expect(allowKey()).toBeNull(); // a jump to its end leaves the middle unread
    for (let top = 800; top < end; top += AREA - PINNED) scrollTo(top);
    scrollTo(end);
    expect(allowKey()).toEqual(ALLOWS);
    expect(root.querySelector("[data-part=scroll-hint]")).toBeNull();
  });
});

describe("a bar that got another room", () => {
  const room = (height: string): void => document.documentElement.style.setProperty("--bar-height", height);
  beforeEach(() => room("1000px"));
  afterEach(() => document.documentElement.removeAttribute("style"));

  it.each<[string, OverlayInput, number, number, number, number]>([
    ["a question", question, 300, 0, 800, 800],
    ["a question as high as the panel", question, AREA, 700, 800, 800],
    ["a failure", failure, 120, 0, 800, 620],
    ["a question longer than the panel, out of view above", question, AREA + 1, 1101, 800, 800],
    ["a question longer than the panel, out of view below", question, AREA + 1, 500, 800, 800],
    ["not one longer than the panel that is being read", question, AREA + 1, 1100, 800, 1100],
  ])("brings back %s", (_what, input, height, scrolled, top, expected) => {
    block = { top, height };
    handle(...working, { type: "ui/open" }, input);
    pass(0);
    body().scrollTop = scrolled;
    draw(current);
    pass(0);
    expect(body().scrollTop).toBe(scrolled); // the same room
    room("448px");
    draw(current);
    pass(0);
    expect(body().scrollTop).toBe(expected);
  });

  it("leaves the panel where it is once the question went away in the same moment", () => {
    block = { top: 800, height: 120 };
    handle(...working, { type: "ui/open" }, question);
    pass(0);
    body().scrollTop = 500;
    room("448px");
    draw(current);
    handle({ type: "done", task: "t1", summary: "Sent", steps: 1 });
    block = { top: 0, height: 0 }; // hidden
    pass(0);
    expect(body().scrollTop).toBe(500);
  });

  it("leaves the panel where it is while nothing is asked", () => {
    block = { top: 800, height: 120 };
    handle(...working, { type: "ui/open" });
    room("448px");
    draw(current);
    pass(0);
    expect(body().scrollTop).toBe(0);
  });
});

describe("a failure under a long answer in the panel", () => {
  it("is brought into view once", () => {
    block = { top: 800, height: 120 };
    handle(...working, { type: "ui/open" }, failure);
    pass(0);
    expect(body().scrollTop).toBe(620);
    body().scrollTop = 0;
    handle({ type: "ui/unsaved", reason: "the disk is full" });
    pass(0);
    expect(body().scrollTop).toBe(0);
  });

  it("does not move the panel for a task that ended well", () => {
    block = { top: 800, height: 120 };
    handle(...working, { type: "ui/open" }, { type: "done", task: "t1", summary: "Sent", steps: 1 });
    pass(0);
    expect(body().scrollTop).toBe(0);
  });
});

describe("the buttons in the panel", () => {
  it.each<[string, string, OverlayInput]>([["a question", "Skip", question], ["a failure", "Dismiss", failure]])("of %s are outside what scrolls, so they stay in view and nothing passes behind them", (_name, label, input) => {
    handle(...working, { type: "ui/open" }, input);
    const button = [...root.querySelectorAll("button")].find((each) => (each.textContent || each.getAttribute("aria-label")) === label) as HTMLButtonElement;
    expect(body().contains(button)).toBe(false);
    expect(button.closest("[hidden]")).toBeNull();
  });

  it("Pause and Stop are outside it too while the task runs; the request, time and tags go back to the steps after it", () => {
    const head = (): HTMLElement => part("[data-part=now-head]");
    const stop = (): HTMLButtonElement | undefined => [...head().querySelectorAll("button")].find((each) => each.textContent === "Stop");
    handle(...working, { type: "ui/open" });
    for (const input of [question, { type: "paused", task: "t1", reason: "Paused", resumable: true }] as OverlayInput[]) {
      handle(input);
      expect([body().contains(head()), stop() !== undefined, head().closest("[hidden]")]).toEqual([false, true, null]);
      expect(part("[data-part=request]").title).toBe("Send the totals");
    }
    handle(failure);
    expect([part("[data-part=now]").firstElementChild === head(), stop()]).toEqual([true, undefined]);
    handle({ type: "ui/dismiss" }, { type: "ui/open" });
    expect([head().closest("[hidden]") === null, part("[data-part=ask-foot]").hidden]).toEqual([false, true]);
  });
});

describe("the hint of a question longer than the panel", () => {
  const hint = (): string => part("[data-part=scroll-hint-said]").textContent ?? "";

  it.each([["Send", "Send"], ["Yuborish", "Yuborish"], ["", "Allow"]])("says how to turn on the button that says “%s”", (allow, label) => {
    block = { top: 800, height: 900 };
    handle(...working, { type: "ui/open" }, { ...question, allow } as OverlayInput);
    Object.defineProperty(body(), "scrollHeight", { value: 1700, configurable: true });
    pass(0);
    pass(SEEN_AFTER_MS);
    expect(hint()).toBe(`Scroll to the end to turn on ${label}.`);
    Object.defineProperty(body(), "scrollHeight", { value: 801, configurable: true });
    pass(0);
    expect(hint()).toBe(`Scroll to the end to turn on ${label}.`); // one pixel left to scroll
    body().scrollTop = 1690;
    pass(0);
    expect(hint()).toBe(`Scroll up to turn on ${label}.`);
    body().scrollTop = 800;
    pass(0);
    Object.defineProperty(body(), "scrollHeight", { value: 0, configurable: true });
    pass(0);
    expect(hint()).toBe(`See the whole question to turn on ${label}.`);
  });
});

describe("a question that comes back when the page is loaded again", () => {
  const load = (defaultView: "pill" | "panel"): void => {
    current = initialState({ defaultView, uiLocale: "en" });
    handle({ type: "ui/pickUp", task: "t1", text: "Send the totals", at: 0, mode: "act" }, question);
  };

  it("must be in view in the panel before it can be allowed", () => {
    block = { top: 800, height: 120 };
    load("panel");
    expect(allowKey()).toBeNull();
    pass(0);
    expect(body().scrollTop).toBe(620);
    expect(allowKey()).toBeNull();
    pass(SEEN_AFTER_MS);
    pass(SEEN_AFTER_MS);
    expect(allowKey()).toEqual(ALLOWS);
  });
});

describe("a question too long for the pill", () => {
  const nothing = async (): Promise<void> => void (await Promise.resolve());
  /** The question's words are `px` high, on a pill that shows 160 px of them. */
  const height = (px: number): void => {
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(px);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(160);
  };
  const names = (): (string | null)[] => [...root.querySelectorAll("[data-part=pill] button")].map((each) => each.getAttribute("aria-label") ?? each.textContent);

  beforeEach(() => {
    block = { top: 0, height: 900 };
  });

  afterEach(() => vi.restoreAllMocks());

  it("opens the panel, which allows it once all of it was in view, and goes back to the pill once answered", async () => {
    height(162);
    handle(...working, question);
    await nothing();
    expect(current.view).toBe("panel");
    expect(allowKey()).toBeNull();
    handle({ type: "ui/answer", allow: false });
    expect(current.view).toBe("pill");
  });

  it("goes back to the pill also when another question took its place", async () => {
    height(162);
    handle(...working, question);
    await nothing();
    height(20);
    handle({ ...question, id: "c2" } as OverlayInput);
    expect(current.view).toBe("panel");
    handle({ type: "ui/answer", allow: false });
    expect(current.view).toBe("pill");
  });

  it("stays collapsed when the person puts it away, and is not allowed there", async () => {
    height(162);
    handle(...working, { type: "ui/open" }, question);
    await nothing();
    handle({ type: "ui/close" });
    await nothing();
    expect(current.view).toBe("pill");
    expect(allowKey()).toBeNull();
    expect(names()).toEqual(["Expand", "Skip", "Stop"]);
    handle({ type: "ui/open" }, { type: "ui/close" });
    await nothing();
    expect([current.view, allowKey()]).toEqual(["pill", null]);
  });

  it("does not hold back one that the pill shows whole, nor the question after it", async () => {
    height(161);
    handle(...working, question);
    await nothing();
    expect([current.view, allowKey()]).toEqual(["pill", ALLOWS]);
    handle({ type: "ui/tallQuestion", id: "c0" });
    expect(allowKey()).toEqual(ALLOWS);
  });

  it("does not open the panel for a long step or failure", async () => {
    height(900);
    handle(...working);
    handle(failure);
    await nothing();
    expect(current.view).toBe("pill");
  });
});

describe("an answer button whose label is a whole sentence", () => {
  it("keeps the whole label for a screen reader and on hover", () => {
    const label = "Send the sales report of the third quarter with all of its attachments to everyone in Finance and copy the heads of both offices";
    handle(...working, { ...question, allow: label } as OverlayInput);
    const allow = part("[data-part=pill] .btn.primary");
    expect([allow.textContent, allow.title]).toEqual([label, label]);
    expect([...part("[data-part=pill] .actions").children].slice(1).map((each) => each.textContent)).toEqual(["Skip", "Stop"]);
  });
});

describe("the pill", () => {
  const wrapsTitle = (...inputs: OverlayInput[]): boolean => {
    document.head.innerHTML = `<style>${css}</style>`;
    handle(...working, ...inputs);
    return getComputedStyle(part("[data-part=title]")).whiteSpace === "pre-wrap";
  };
  const busy: OverlayInput = { type: "hands", task: "t1", agreement: "a1", state: "busy", until_ms: 3000 };

  it.each<[string, OverlayInput[]]>([["a question", [question]], ["a failure", [failure]], ["the click-through notice", [busy]]])("shows the whole of %s, on as many lines as it takes", (_name, inputs) => {
    expect(wrapsTitle(...inputs)).toBe(true);
  });

  it("gives a notice lines of its own, under a question", () => {
    const notice = "Dastyor could not be made clickable again: the bar may not take clicks. Restart it if it stays so.";
    expect(wrapsTitle(busy, { type: "hands", task: "t1", state: "free", agreement: "a1", notice }, question)).toBe(true);
    const { order, flexBasis, whiteSpace } = getComputedStyle(part("[data-part=pill] [data-part=meta]"));
    expect(part("[data-part=pill] [data-part=meta]").textContent).toBe(notice);
    expect([order, flexBasis, whiteSpace]).toEqual(["1", "100%", "pre-wrap"]);
  });

  it("keeps a step on one line", () => {
    expect(wrapsTitle()).toBe(false);
  });
});
