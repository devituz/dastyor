import { Aim } from "./aim";
import { el, setAttr, setShown, setText } from "./dom";
import { HistoryDrawer, type ReadHistory } from "./historyDrawer";
import { icon, type IconName } from "./icons";
import { elapsed } from "../core/format";
import {
  asksInPanel,
  canAllow,
  drawnInFull,
  guideComplete,
  handsPause,
  hasSetupGaps,
  isRunning,
  partsToSee,
  PICTURE_MAX_SIDE,
  taskMode,
  type AskPart,
  type ConfirmRequest,
  type OverlayState,
  type Phase,
} from "../core/overlayState";
import type { Intent } from "../core/intent";
import { isPreviewDataUrl, type OverlayMode } from "../core/protocol";
import { forInputMethod, NO_KEY_LABELS, type KeyLabels } from "../core/shortcuts";
import { HANDS_PAUSED, PAUSED, WAITS_FOR_HANDS, wordsFor, type ButtonName, type Named, type Way, type Words } from "../core/words";
import { MODES } from "./modes";

export type { Intent };

export type Emit = (intent: Intent) => void;
export type Show = (state: OverlayState) => void;

/**
 * How the view tells what is within the panel's visible scroll area: where an element's top and bottom edges are,
 * in one set of coordinates for every element, and a way to look again once the page is laid out. A page that
 * cannot be seen at all (`hidden`: its window minimised, covered or on another Space) sees nothing, wherever its
 * parts are laid out; `onShown` says when it can be seen again.
 */
export interface Seeing {
  edges(node: Element): { top: number; bottom: number };
  later(run: () => void): void;
  hidden?(): boolean;
  onShown?(run: () => void): void;
  /** Says when the page stops being visible. */
  onHidden?(run: () => void): void;
  /** Milliseconds on a clock that only goes forward. */
  now(): number;
  /** Runs `run` once, `ms` from now. */
  after(ms: number, run: () => void): void;
}

const pageHidden = (): boolean => typeof document !== "undefined" && document.hidden;

/** Calls `run` once, the next time the page can be seen. */
function onceShown(run: () => void): void {
  const shown = (): void => {
    if (pageHidden()) return;
    document.removeEventListener("visibilitychange", shown);
    run();
  };
  document.addEventListener("visibilitychange", shown);
}

/** Runs `run` on the next frame, or on a timer if no frame comes first; once. */
function nextFrame(run: () => void): void {
  if (typeof requestAnimationFrame !== "function") {
    queueMicrotask(run);
    return;
  }
  // WebKit runs no animation frames in a page that is not on screen, so a timer looks again too: whichever comes
  // first, once.
  let done = false;
  const once = (): void => {
    if (done) return;
    done = true;
    run();
  };
  requestAnimationFrame(once);
  setTimeout(once, LOOK_AGAIN_MS);
}

export const PAGE_SEEING: Seeing = {
  edges: (node) => {
    const { top, bottom } = node.getBoundingClientRect();
    return { top, bottom };
  },
  // A hidden page waits until it can be seen: the timer must not count a covered window's parts as looked at.
  later: (run) => (pageHidden() ? onceShown(() => nextFrame(run)) : nextFrame(run)),
  hidden: pageHidden,
  onShown: (run) => {
    if (typeof document === "undefined") return;
    document.addEventListener("visibilitychange", () => {
      if (!pageHidden()) run();
    });
  },
  onHidden: (run) => {
    if (typeof document === "undefined") return;
    document.addEventListener("visibilitychange", () => {
      if (pageHidden()) run();
    });
  },
  now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  after: (ms, run) => void setTimeout(run, ms),
};

/** How long an edge of a question's part must stay in view, without a break, before it counts as seen. */
export const SEEN_AFTER_MS = 500;

/** How long the panel waits for a frame before looking again without one. */
export const LOOK_AGAIN_MS = 100;

type Tone = "blue" | "amber" | "green" | "red" | "grey";

interface ButtonSpec {
  label: string;
  intent: Intent;
  primary?: boolean;
  /** Drawn as a small round button with this icon; the label becomes its accessible name. */
  icon?: IconName;
  /** The shortcut drawn on the button as a key cap. */
  key?: keyof KeyLabels;
  /** The question it answers: the same words under another question are another button. */
  answers?: string;
  /** What it does, said on hover. */
  help?: string;
  /** Greyed out: it keeps its place and does nothing. */
  off?: boolean;
  /** It takes a pointer's click however short it has been there (`Aim`). */
  atOnce?: true;
}

/** The bar's own buttons, but for their words. */
const CONTROLS: Record<Exclude<ButtonName, "skip">, Omit<ButtonSpec, "label" | "help">> = {
  expand: { intent: { type: "open" }, icon: "expand", key: "toggle" },
  /** Without its key, which would only crowd the pill of a task that runs. */
  steps: { intent: { type: "open" }, icon: "expand" },
  pause: { intent: { type: "pause" }, icon: "pause", key: "pause" },
  stop: { intent: { type: "stop" }, key: "stop", atOnce: true },
  resume: { intent: { type: "resume" }, primary: true, key: "pause" },
  dismiss: { intent: { type: "dismiss" }, icon: "dismiss" },
  next: { intent: { type: "guideNext" }, primary: true },
  guideDone: { intent: { type: "guideNext" }, primary: true },
};

const wordsOf = ({ uiLocale }: OverlayState): Words => wordsFor(uiLocale);

function control(name: keyof typeof CONTROLS, state: OverlayState): ButtonSpec {
  const [label, help] = wordsOf(state).buttons[name];
  return { ...CONTROLS[name], label, help };
}

interface Recovery {
  button: ButtonSpec;
  hint: string;
}

/** Where a failure can be put right: the app to share, or a permission of macOS that is missing. */
function recoveryFor(state: OverlayState): Recovery | null {
  if (state.phase !== "failed") return null;
  const words = wordsOf(state);
  if (state.cause === "pickApp") {
    return { button: { label: words.openPrivacy, intent: { type: "openPane", pane: "privacy" } }, hint: words.privacyHint };
  }
  if (/\b(accessibility|screen recording|screen capture|not trusted|tcc)\b/i.test(`${state.message} ${state.detail}`)) {
    return { button: { label: words.givePermissions, intent: { type: "openWelcome" } }, hint: words.permissionsHint };
  }
  return null;
}

/** How to stop, and to pause, a task in this mode. */
function tips({ mode, pauseOnInput }: OverlayState, { ready }: Words): string {
  const pause = !pauseOnInput ? "" : mode === "act" ? ready.pauseInAct : mode === "background" ? ready.pauseInBackground : "";
  return [ready.stop, pause].filter((tip) => tip !== "").join(" · ");
}

const TONES: Record<Phase, Tone> = {
  idle: "blue",
  prompt: "blue",
  thinking: "blue",
  working: "blue",
  guiding: "amber",
  paused: "amber",
  confirm: "amber",
  undone: "amber",
  done: "green",
  failed: "red",
  stopped: "grey",
};

/** Puts a key cap on a button, changes it, or takes it off; hidden from screen readers, which read the label. */
function setHint(button: HTMLElement, hint: string): void {
  let cap = button.querySelector("kbd");
  if (hint === "") return void cap?.remove();
  if (cap === null) {
    cap = el("kbd", { class: "key-hint", "aria-hidden": "true" });
    button.append(cap);
  }
  setText(cap, hint);
}

/** Names an icon button for a screen reader, and says on hover what it does. */
function setHelp(button: HTMLElement, [name, does]: Named): void {
  setAttr(button, "aria-label", name);
  setAttr(button, "title", `${name}: ${does}`);
}

const hintOf = (spec: ButtonSpec, labels: KeyLabels): string => (spec.key === undefined ? "" : labels[spec.key]);

/** What the stylesheet and `Aim` go by. */
function markButton(button: HTMLButtonElement, spec: ButtonSpec): void {
  const { type } = spec.intent;
  setAttr(button, "data-at-once", spec.atOnce === true ? "true" : null);
  setAttr(button, "data-pauses", type === "pause" && !button.disabled ? "true" : null);
  setAttr(button, "data-aside", type === "stop" || type === "dismiss" ? "true" : null);
}

function buttonFor(spec: ButtonSpec, emit: Emit, hint: string): HTMLButtonElement {
  const attrs: Record<string, string> = { type: "button", class: spec.primary === true ? "btn primary" : "btn" };
  if (spec.icon !== undefined) attrs["aria-label"] = spec.label;
  // The label of an answer can be a whole sentence: the button cuts it, and shows all of it on hover.
  if (spec.answers !== undefined) attrs["title"] = spec.label;
  else if (spec.help !== undefined) attrs["title"] = `${spec.label}: ${spec.help}`;
  const button = el("button", attrs, [spec.icon === undefined ? el("span", { class: "btn-label" }, [spec.label]) : icon(spec.icon)]);
  if (spec.icon !== undefined) button.classList.add("icon");
  setHint(button, hint);
  button.disabled = spec.off === true;
  markButton(button, spec);
  button.addEventListener("click", () => emit(spec.intent));
  return button;
}

/** A button in the page: `spot` is what decides where in its row it is, and `since` when it came there. */
interface PlacedButton {
  key: string;
  node: HTMLButtonElement;
  spot: string;
  since: number;
}

/**
 * A row of buttons. A button that stays keeps its element, so a press on it is not lost when others come or go, and
 * one that comes or moves takes no pointer's click until it could have been aimed at (`Aim`).
 */
class ButtonRow {
  readonly node = el("span", { class: "actions" });
  private placed: PlacedButton[] = [];
  /** Where the row's fixed end was last seen, from the corner of the pill or panel. */
  private at = { x: 0, y: 0 };

  /** `fixed`: the end of the row that stays where it is as buttons come and go. */
  constructor(
    private readonly emit: Emit,
    private readonly aim: Aim,
    private readonly fixed: "left" | "right",
  ) {}

  update(specs: ButtonSpec[], labels: KeyLabels): void {
    const before = this.placed;
    const keys = specs.map((spec) => JSON.stringify([spec, hintOf(spec, labels)]));
    if (keys.join() === before.map(({ key }) => key).join()) return;
    const spots = this.spots(specs, labels);
    const since = spots.map((spot) => before.find((button) => button.spot === spot)?.since ?? this.aim.now());
    this.placed = specs.map((spec, i) => {
      const key = keys[i] as string;
      const now = { spot: spots[i] as string, since: since[i] as number };
      const kept = before.find((button) => button.key === key);
      return kept === undefined ? this.draw(spec, key, hintOf(spec, labels), now) : Object.assign(kept, now);
    });
    this.place(before);
  }

  /** Looks where the row is now, once the page around it is drawn: if it moved, its buttons came there just now. */
  look(): void {
    const from = (this.node.closest(".glass") as HTMLElement).getBoundingClientRect();
    const { left, right, top } = this.node.getBoundingClientRect();
    const at = { x: (this.fixed === "right" ? right : left) - from.left, y: top - from.top };
    // Less than two pixels is rounding, as while the bar's opening animation runs.
    if (Math.hypot(at.x - this.at.x, at.y - this.at.y) < 2) return;
    this.at = at;
    for (const button of this.placed) button.since = this.aim.now();
  }

  /** Where each button is: it stays there while it and all between it and the fixed end stay the same. */
  private spots(specs: ButtonSpec[], labels: KeyLabels): string[] {
    const shown = specs.map((spec) => [spec.label, hintOf(spec, labels), spec.answers]);
    return shown.map((_, i) => JSON.stringify(this.fixed === "right" ? shown.slice(i) : shown.slice(0, i + 1)));
  }

  private draw(spec: ButtonSpec, key: string, hint: string, now: Pick<PlacedButton, "spot" | "since">): PlacedButton {
    const send: Emit = (intent) => {
      if (this.aim.meantFor(button.since)) this.emit(intent);
    };
    const button: PlacedButton = { key, node: buttonFor(spec, send, hint), ...now };
    return button;
  }

  /** Puts new buttons around those that stay, which never leave the page: a browser drops the press on one that does. */
  private place(before: PlacedButton[]): void {
    for (const button of before) if (!this.placed.includes(button)) button.node.remove();
    this.placed.forEach(({ node }, i) => {
      const at = this.node.children.item(i);
      if (at !== node) this.node.insertBefore(node, at);
    });
  }
}

/** A child that is in the page only while it has something to say, so tests and screen readers see none. */
class Optional {
  constructor(
    private readonly parent: HTMLElement,
    readonly node: HTMLElement,
    private readonly before: () => Node | null,
  ) {}

  update(text: string): void {
    if (text === "") {
      if (this.node.isConnected || this.node.parentNode !== null) this.node.remove();
      return;
    }
    setText(this.node, text);
    if (this.node.parentNode !== this.parent) this.parent.insertBefore(this.node, this.before());
  }
}

const BRIDGE_LABEL = "Dastyor";
/** How much of the last visible page "Show the rest" keeps in view, so the reader does not lose their place. */
const PAGE_OVERLAP = 24;

/** The picture an open question may carry; nothing else ever becomes its `src`. */
function confirmPreview(state: OverlayState): string {
  const confirm = state.phase === "confirm" ? state.confirm : null;
  if (confirm === null || confirm.picture === "missing") return "";
  return isPreviewDataUrl(confirm.preview) ? confirm.preview : "";
}

const fitsOnScreen = (image: HTMLImageElement): boolean =>
  image.naturalWidth > 0 &&
  image.naturalHeight > 0 &&
  image.naturalWidth <= PICTURE_MAX_SIDE &&
  image.naturalHeight <= PICTURE_MAX_SIDE;

/**
 * A question's picture, under the question and never over its buttons. It says whether it could be drawn:
 * only a picture that loaded, at most `PICTURE_MAX_SIDE` pixels each way, counts as shown.
 * It is in the page only while the question is open; once it closes the picture is let go.
 */
class Preview {
  readonly node: HTMLElement;
  /** The picture drawn now, if any. */
  image: HTMLImageElement | null = null;
  private shown = "";

  constructor(
    private readonly parent: HTMLElement,
    private readonly before: () => Node | null,
    private readonly report: (id: string, shown: boolean) => void,
  ) {
    this.node = el("div", { class: "preview" });
  }

  /** What stands for the picture in the page: the picture, or its empty frame. */
  drawn(): HTMLElement {
    return this.image === null ? this.node : this.image;
  }

  update(source: string, id: string, alt: string): void {
    if (source === "") {
      this.node.remove();
      this.image?.removeAttribute("src");
      this.image = null;
      this.shown = "";
      return;
    }
    const key = `${id}\n${source}`;
    if (key !== this.shown) {
      this.image?.removeAttribute("src");
      // A new image for each question, so a late answer from an earlier one names that one's id.
      const image = el("img", { alt, "data-part": "preview", draggable: "false" });
      // A picture let go of since says nothing: only the one in the page now can be shown.
      image.addEventListener("load", () => this.image === image && this.report(id, fitsOnScreen(image)));
      image.addEventListener("error", () => this.image === image && this.report(id, false));
      image.setAttribute("src", source);
      this.node.replaceChildren(image);
      this.image = image;
      this.shown = key;
    }
    if (this.node.parentNode !== this.parent) this.parent.insertBefore(this.node, this.before());
  }
}

/** A stretch of a part, in px from its top. */
type Stretch = { from: number; to: number };

/** What is left of `whole` outside all of `gone`, in order. */
function without(whole: Stretch[], gone: Stretch[]): Stretch[] {
  return gone.reduce(
    (left, { from, to }) =>
      left.flatMap((one) =>
        [
          { from: one.from, to: Math.min(one.to, from) },
          { from: Math.max(one.from, to), to: one.to },
        ].filter((rest) => rest.to - rest.from > 0.01),
      ),
    whole,
  );
}

/** The same stretches with those that touch made one, in order. */
function joined(all: Stretch[]): Stretch[] {
  const out: Stretch[] = [];
  for (const { from, to } of [...all].sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last !== undefined && from <= last.to + 0.01) last.to = Math.max(last.to, to);
    else out.push({ from, to });
  }
  return out;
}

/** Whether a part has kept its height, but for the rounding of a scroll position. */
const sameHeight = (a: number, b: number): boolean => Math.abs(a - b) < 0.5;

/** What was seen of a part of this height, and since when the rest that is in view has been so without a break. */
type Sight = { height: number; seen: Stretch[]; waiting: (Stretch & { since: number })[] };

/**
 * Which parts of a question have been within the panel's visible scroll area: a part counts once every stretch of it,
 * from its top to its bottom, has stayed inside for `SEEN_AFTER_MS` without a break, at the same time or as the person
 * scrolled. A part taller than the area counts once it was scrolled through; a jump from its top to its end leaves the
 * middle unseen. A stretch that leaves the area, or a page that stops being visible, starts its wait again; scrolling
 * that keeps it inside does not. A part whose height changes was laid out anew and starts from nothing. The question's
 * buttons, which stay at the bottom of the area, cover what is under them. A part, or an area, with no height is not
 * seen.
 */
class SeenParts {
  private id = "";
  private wanted: [AskPart, HTMLElement][] = [];
  private readonly sights = new Map<AskPart, Sight>();
  /** When the next look for a wait to end is due, if one is. */
  private dueAt: number | null = null;
  private waiting = false;
  /** The question whose parts were last looked for on a page that could be seen and was laid out. */
  private looked = "";

  constructor(
    private readonly scroller: HTMLElement,
    private readonly cover: HTMLElement,
    private readonly seeing: Seeing,
    private readonly report: (id: string, part: AskPart) => void,
    private readonly checked: () => void,
    /** Content may have moved, whether or not a part is watched. */
    private readonly moved: () => void,
  ) {
    scroller.addEventListener("scroll", () => this.check(), { passive: true });
    if (typeof ResizeObserver === "function") {
      // The area, what it holds (steps unfolding) and the pinned footer: content can move with no scroll
      // and no change to the area's own size.
      const sizes = new ResizeObserver(() => this.check());
      for (const node of [scroller, cover, ...scroller.children]) sizes.observe(node);
    }
    seeing.onShown?.(() => this.check());
    seeing.onHidden?.(() => this.stopWaiting());
  }

  /** Watches these parts of the question `id`, those not seen yet; for another question, from the start. */
  watch(id: string, parts: [AskPart, HTMLElement][]): void {
    if (id !== this.id) {
      this.sights.clear();
      this.looked = "";
    }
    this.id = id;
    this.wanted = parts;
    if (id === "" || parts.length === 0 || this.waiting) return;
    this.waiting = true;
    this.seeing.later(() => {
      this.waiting = false;
      this.check();
    });
  }

  /** Looks now: the view moved content (steps folded or unfolded) and a part may have left the area or come in. */
  relook(): void {
    this.check();
  }

  /** The question left the panel: whatever was seen of it counts for nothing. */
  forget(): void {
    this.watch("", []);
  }

  /** True once the parts of the question `id` have been looked for at least once, on a page that could be seen. */
  hasLooked(id: string): boolean {
    return id !== "" && this.looked === id;
  }

  /**
   * The visible band: the scroll area above the footer pinned over its bottom. A footer that covers the whole area
   * leaves no band (null), as does an area with no height.
   */
  private band(): { top: number; bottom: number } | null {
    const area = this.seeing.edges(this.scroller);
    const cover = this.seeing.edges(this.cover);
    const covers = cover.bottom > cover.top && cover.bottom > area.top;
    const bottom = covers ? Math.min(area.bottom, Math.max(area.top, cover.top)) : area.bottom;
    return bottom - area.top > 0 ? { top: area.top, bottom } : null;
  }

  /**
   * How far to scroll, up (negative) or down, to bring the first part not yet seen, in the page's order, towards
   * view: at most one band's height less `overlap`, and within `room` (how far the area can scroll each way).
   * 0 when every part was seen or none can be brought nearer. It only measures: seeing is still `check`'s alone.
   */
  towardUnseen(room: { up: number; down: number }, overlap: number): number {
    const band = this.band();
    if (band === null) return 0;
    const page = Math.max(band.bottom - band.top - overlap, overlap);
    const margin = Math.min(8, (band.bottom - band.top) / 4);
    const parts = this.wanted
      .map(([part, node]) => ({ part, box: this.seeing.edges(node) }))
      .filter(({ box }) => box.bottom - box.top > 0)
      .sort((a, b) => a.box.top - b.box.top);
    for (const { part, box } of parts) {
      // The first stretch neither seen nor in view now.
      const [next] = without(this.unseen(part, box.bottom - box.top), [{ from: band.top - box.top - 1, to: band.bottom - box.top + 1 }]);
      if (next === undefined) continue;
      const from = box.top + next.from;
      const to = box.top + next.to;
      const delta =
        from >= band.bottom
          ? // Below: towards the part's bottom, but not past where the stretch begins.
            Math.min(box.bottom - band.bottom + margin, from - band.top - margin)
          : // Above: towards the part's top, but not past where the stretch ends.
            Math.max(box.top - band.top - margin, to - band.bottom + margin);
      const moved = Math.max(-Math.min(page, room.up), Math.min(delta, page, room.down));
      if (Math.abs(moved) >= 1) return moved;
    }
    return 0;
  }

  /** The stretches of a part of this height that do not count as seen yet. */
  private unseen(part: AskPart, height: number): Stretch[] {
    const sight = this.sights.get(part);
    return without([{ from: 0, to: height }], sight !== undefined && sameHeight(sight.height, height) ? sight.seen : []);
  }

  /** No wait goes on; what was seen stays seen. */
  private stopWaiting(): void {
    for (const sight of this.sights.values()) sight.waiting = [];
  }

  /** True while all that is not yet seen is inside the area, only waiting for its time: there is nothing to scroll to. */
  onlyWaiting(): boolean {
    const parts = this.wanted
      .map(([part]) => this.sights.get(part))
      .filter((sight) => sight === undefined || without([{ from: 0, to: sight.height }], sight.seen).length > 0);
    return (
      parts.length > 0 &&
      parts.every(
        (sight) =>
          sight !== undefined && without([{ from: 0, to: sight.height }], [...sight.seen, ...sight.waiting]).length === 0,
      )
    );
  }

  private check(): void {
    this.moved();
    if (this.id === "" || this.wanted.length === 0) return;
    // Nothing on a page that cannot be seen has been looked at, however it is laid out, and no wait goes on.
    if (this.seeing.hidden?.() === true) {
      this.stopWaiting();
      return;
    }
    const band = this.band();
    if (band === null) {
      this.stopWaiting();
      return;
    }
    this.looked = this.id;
    const now = this.seeing.now();
    let due: number | null = null;
    for (const [part, node] of this.wanted) {
      const { top, bottom } = this.seeing.edges(node);
      const height = bottom - top;
      if (height <= 0) {
        const sight = this.sights.get(part);
        if (sight !== undefined) sight.waiting = [];
        continue;
      }
      let sight = this.sights.get(part);
      if (sight === undefined || !sameHeight(sight.height, height)) sight = { height, seen: [], waiting: [] };
      this.sights.set(part, sight);
      const view = { from: Math.max(0, band.top - top - 1), to: Math.min(height, band.bottom - top + 1) };
      // What left the area did so at some moment since the last look: when is not known (a scroll event or a timer can
      // come late), so however long ago its wait began, it does not count, and its wait starts again.
      const stayed = sight.waiting
        .map(({ from, to, since }) => ({ from: Math.max(from, view.from), to: Math.min(to, view.to), since }))
        .filter(({ from, to }) => to > from);
      const come = view.to > view.from ? without([view], [...sight.seen, ...stayed]) : [];
      const waiting = [...stayed, ...come.map((one) => ({ ...one, since: now }))];
      sight.seen = joined([...sight.seen, ...waiting.filter(({ since }) => now - since >= SEEN_AFTER_MS)]);
      sight.waiting = waiting.filter(({ since }) => now - since < SEEN_AFTER_MS);
      for (const { since } of sight.waiting) due = Math.min(due ?? Infinity, since + SEEN_AFTER_MS);
      if (this.unseen(part, height).length === 0) this.report(this.id, part);
    }
    this.lookAgainAt(due);
    this.checked();
  }

  /** Looks again when the earliest wait in progress ends, unless a look is already due by then. */
  private lookAgainAt(due: number | null): void {
    if (due === null || (this.dueAt !== null && this.dueAt <= due)) return;
    this.dueAt = due;
    this.seeing.after(Math.max(0, due - this.seeing.now()), () => {
      if (this.dueAt === due) this.dueAt = null;
      this.check();
    });
  }
}

/** A labelled part of a question: who says it, then what is said, always as plain text. */
class AskBlock {
  readonly node: HTMLElement;
  private readonly label: HTMLElement;

  constructor(
    part: string,
    readonly body: HTMLElement,
  ) {
    this.label = el("span", { class: "ask-label" });
    this.node = el("div", { class: `ask-block ${part}`, "data-part": part }, [this.label, body]);
  }

  /** Who says it; "" says nothing about that. */
  setLabel(label: string): void {
    setText(this.label, label);
    setShown(this.label, label !== "");
  }
}

const firstLine = (text: string): string => text.split("\n")[0] ?? "";

function guideMeta(state: OverlayState): string {
  const { guide } = state;
  return guide === null ? "" : wordsOf(state).guideStep(guide.n, guide.total);
}

function isLastGuide(state: OverlayState): boolean {
  if (state.guide === null) return true;
  return guideComplete(state) && state.guideIndex >= state.guides.length - 1;
}

const guideButton = (state: OverlayState): ButtonSpec => control(isLastGuide(state) ? "guideDone" : "next", state);

/** The question's own word for yes. The helper's plain one, for a step whose title begins with no verb, is Dastyor's to translate. */
const allowLabel = ({ allow }: ConfirmRequest, words: Words): string => (allow === "" || allow === "Allow" ? words.allow : allow);

/** Allow works only when the question may be allowed now; one without a picture shows it greyed out until then. */
function answerButtons(state: OverlayState): ButtonSpec[] {
  const { confirm } = state;
  if (confirm === null) return [];
  const words = wordsOf(state);
  const [label, help] = words.buttons.skip;
  const skip: ButtonSpec = { label, help, intent: { type: "answer", allow: false }, key: "skip", answers: confirm.id };
  const off = !canAllow(state);
  if (off && confirm.picture !== "none") return [skip];
  return [{ label: allowLabel(confirm, words), intent: { type: "answer", allow: true }, primary: true, key: "allow", answers: confirm.id, off }, skip];
}

/** Pause, unless your mouse pauses the task before you reach it. Greyed out while it is paused: Resume never takes its place. */
const pauseWith = (state: OverlayState): ButtonSpec[] =>
  handsPause(state) ? [] : [state.phase === "paused" ? { ...control("pause", state), off: true } : control("pause", state)];

// ---- the pill ---------------------------------------------------------------------------------

/** What Claude asked for, on one line. */
const thinkingLine = (state: OverlayState): string =>
  [wordsOf(state).status.thinking, state.request.replace(/\s+/g, " ").trim()].filter((part) => part !== "").join(": ");

const pausedLine = (state: OverlayState): string => wordsOf(state).pauseReasons[state.message] ?? state.message;

interface PillLine {
  /** The whole of it, on hover, where the title is only its start or a word for it. */
  hover?: string;
  title: string;
  meta: string;
  tag: string;
  buttons: ButtonSpec[];
}

/** Which app the running task shares, when Private mode limits it to one. */
const sharingLabel = (state: OverlayState): string => (state.shared === null || !isRunning(state.phase) ? "" : wordsOf(state).sharing(state.shared));

/** The pill's tag names the shared app unless the line has a tag of its own. */
const withSharing = (line: PillLine, state: OverlayState): PillLine => (line.tag === "" ? { ...line, tag: sharingLabel(state) } : line);

/** Something is wrong, so it is said over the line, which keeps its buttons; but a question keeps its title. */
const withNotice = (line: PillLine, state: OverlayState, notice: string): PillLine =>
  state.phase === "confirm" ? { ...line, meta: notice } : { ...line, title: notice, meta: "" };

function pillLine(state: OverlayState): PillLine {
  const line = phaseLine(state);
  // A failed restore is shown over everything: the bar may not take clicks.
  if (state.handsNotice !== "") return withNotice(line, state, state.handsNotice);
  // The pill cannot be clicked while the bar lets clicks through: it offers no buttons, only the stop key.
  if (state.hands !== null) return { title: wordsOf(state).handsBusy, meta: state.notice, tag: "", buttons: [] };
  return state.notice === "" ? line : withNotice(line, state, state.notice);
}

function phaseLine(state: OverlayState): PillLine {
  const words = wordsOf(state);
  const line = { meta: "", tag: "" };
  const [steps, stop, dismiss] = [control("steps", state), control("stop", state), control("dismiss", state)];
  switch (state.phase) {
    case "idle":
    case "prompt":
    case "thinking":
      return { ...line, title: thinkingLine(state), buttons: [steps, ...pauseWith(state), stop] };
    case "working":
      return {
        ...line,
        title: state.step?.title || words.status.working,
        tag: state.step?.dry === true ? words.modes.dry.label : "",
        buttons: [steps, ...pauseWith(state), stop],
      };
    case "guiding":
      return { ...line, title: state.guide?.title ?? "", meta: guideMeta(state), buttons: [guideButton(state), stop] };
    case "paused":
      return { ...line, title: pausedLine(state), buttons: [...(state.resumable ? [control("resume", state)] : []), steps, ...pauseWith(state), stop] };
    case "confirm":
      // One with a picture, or too long for the pill, is allowed in the panel only: the pill can show neither it nor its allow.
      if (asksInPanel(state)) return { ...line, title: words.openToReview, buttons: [control("expand", state), ...answerButtons(state).slice(-1), stop] };
      return { ...line, title: state.confirm?.question ?? "", buttons: [...answerButtons(state), stop] };
    case "undone":
      return { ...line, title: state.message, meta: words.status.undone, buttons: [steps, stop] };
    case "done":
      return { ...line, title: firstLine(state.message), buttons: [control("expand", state), dismiss] };
    case "failed":
      return { ...line, title: firstLine(state.message), meta: state.detail, buttons: [control("expand", state), dismiss] };
    case "stopped":
      return { ...line, title: state.message, buttons: [dismiss] };
  }
}

/**
 * What the bridge says of a pause that the person made just now. The pill keeps its size for these: the hand that made
 * one may be on its way to Stop.
 */
const PLAIN_PAUSES: readonly string[] = [PAUSED, HANDS_PAUSED, WAITS_FOR_HANDS];

/** A pause that says something to act on, such as a step that may have clicked Delete. */
const warnsOnPause = (state: OverlayState): boolean => state.phase === "paused" && !PLAIN_PAUSES.includes(state.message);

/** What must be read shows in full, on more lines if it needs them. */
const showsInFull = (state: OverlayState): boolean =>
  state.phase === "confirm" || state.phase === "failed" || state.hands !== null || warnsOnPause(state);

/** A finished task's pill after its first seconds: how it ended, and a way back to the rest. */
const folded = (state: OverlayState): boolean => !state.fresh && state.phase === "done" && state.notice === "" && state.handsNotice === "";

const foldedLine = (state: OverlayState): PillLine =>
  ({ title: wordsOf(state).status[state.phase], hover: state.message, meta: "", tag: "", buttons: [control("expand", state)] });

type PillSize = "chip" | "short" | "wide";

/** Whether the pill has more to say than the step of a task. */
const saysMore = (state: OverlayState): boolean =>
  showsInFull(state) || state.phase === "done" || state.phase === "guiding" || state.notice !== "" || state.handsNotice !== "";

function pillSize(state: OverlayState): PillSize {
  if (folded(state)) return "chip";
  return saysMore(state) || sharingLabel(state) !== "" || taskMode(state) === "dry" ? "wide" : "short";
}

const ENDED: readonly Phase[] = ["done", "failed", "stopped"];

/** How the task ended, on the node that shows it, and whether it just did: the stylesheet colours it from these. */
function markOutcome(node: Element, state: OverlayState): void {
  const ended = ENDED.includes(state.phase);
  setAttr(node, "data-outcome", ended ? state.phase : null);
  setAttr(node, "data-fresh", ended && state.fresh ? "true" : null);
}

function resultButtons(state: OverlayState): ButtonSpec[] {
  const fix = recoveryFor(state);
  return ENDED.includes(state.phase) ? [...(fix === null ? [] : [fix.button]), control("dismiss", state)] : [];
}

/** What the pill of this size says. */
function shownLine(state: OverlayState, size: PillSize): PillLine {
  if (size === "chip") return foldedLine(state);
  const line = withSharing(pillLine(state), state);
  // Its room is the running task's, so that Stop stays where it is.
  if (size === "short" && state.phase === "paused" && state.message === HANDS_PAUSED) return { ...line, title: wordsOf(state).status.paused, hover: line.title };
  return line;
}

/** One steady line, more for a question or a failure, in one of three widths: it is built once and only its words change. */
class Pill {
  private redraw: () => void = () => {};
  readonly node: HTMLElement;
  private readonly dot = el("span", { class: "dot" });
  private readonly title = el("span", { class: "title", "data-part": "title" });
  private readonly tag: Optional;
  private readonly meta: Optional;
  private readonly buttons: ButtonRow;

  constructor(
    private readonly emit: Emit,
    aim: Aim,
  ) {
    this.buttons = new ButtonRow(emit, aim, "right");
    const grip = el("span", { class: "grip", "aria-hidden": "true" });
    const row = el("div", { class: "pill-row" }, [grip, this.dot, this.title, this.buttons.node]);
    this.tag = new Optional(row, el("span", { class: "tag", "data-part": "tag" }), () => this.title);
    this.meta = new Optional(row, el("span", { class: "meta", "data-part": "meta" }), () => this.buttons.node);
    this.node = el("div", { class: "glass pill", "data-part": "pill", role: "status" }, [row]);
    this.node.addEventListener("mouseleave", () => this.redraw());
  }

  /** A pill does not fold under the pointer, which may be on its way to a button: it does once the pointer has left. */
  update(state: OverlayState, labels: KeyLabels): void {
    const held = this.node.dataset["size"] !== "chip" && this.node.matches(":hover");
    this.redraw = () => this.draw(state, labels);
    this.draw(held && folded(state) ? { ...state, fresh: true } : state, labels);
  }

  /** The pill never has the keyboard, so it shows only the keys that work from any app. */
  private draw(state: OverlayState, labels: KeyLabels): void {
    const size = pillSize(state);
    const line = shownLine(state, size);
    setAttr(this.node, "data-size", size);
    setAttr(this.dot, "data-tone", TONES[state.phase]);
    markOutcome(this.node, state);
    setAttr(this.node, "data-full", showsInFull(state) ? "true" : null);
    setText(this.title, line.title);
    setAttr(this.title, "title", line.hover || line.title);
    this.tag.update(line.tag);
    this.meta.update(line.meta);
    this.buttons.update(line.buttons, { ...NO_KEY_LABELS, toggle: labels.toggle, stop: labels.stop });
    this.buttons.look();
    this.reportTall(state);
  }

  /** Sends a question the pill has no room for to the panel, after this draw. */
  private reportTall({ phase, confirm }: OverlayState): void {
    const tall = this.title.scrollHeight > this.title.clientHeight + 1;
    if (tall && phase === "confirm" && confirm !== null) queueMicrotask(() => this.emit({ type: "tallQuestion", id: confirm.id }));
  }
}

// ---- the panel --------------------------------------------------------------------------------

/** The bar at rest, or the whole task: its steps, the question it asks and the answer. */
class Panel {
  readonly node: HTMLElement;
  private readonly dot = el("span", { class: "dot" });
  private readonly status = el("span", { class: "status", "data-part": "status" });
  private readonly head: HTMLElement;
  /** Buttons built once, whose key caps follow the bindings. */
  private readonly hinted: [HTMLElement, keyof KeyLabels][] = [];
  private readonly readyTitle = el("p", { class: "ready-title" });
  private readonly readyHow = el("p", { class: "ready-how" });
  private readonly readySees = el("p", { class: "ready-note", "data-part": "ready-sees" });
  private readonly readyTips = el("p", { class: "ready-note", "data-part": "ready-tips" });
  private readonly ready = el("section", { class: "ready", "data-part": "ready" }, [this.readyTitle, this.readyHow, this.readySees, this.readyTips]);
  private readonly settingsButton: HTMLButtonElement;
  private readonly historyButton: HTMLButtonElement;
  private readonly collapse: HTMLButtonElement;
  /** The same in the status row while a task runs, when the row of modes is away. */
  private readonly collapseRunning: HTMLButtonElement;
  private readonly tools: HTMLElement;
  private readonly modeRow: HTMLElement;
  private readonly modes = new Map<OverlayMode, HTMLButtonElement>();
  /** The mode the task runs in, while the row of modes is away. */
  private readonly runMode = el("span", { class: "tag", "data-part": "run-mode" });
  private readonly demoBanner = el("div", { class: "banner", "data-part": "demo-banner", role: "status" });
  private readonly setupText = el("span", { class: "banner-text" });
  private readonly setupButton = el("button", { type: "button", class: "btn banner-button", "data-part": "setup-permissions" });
  private readonly setupBanner = el("div", { class: "banner", "data-part": "setup-banner", role: "status" }, [this.setupText, this.setupButton]);
  /** Why the helper ended, or a choice was not kept. */
  private readonly note = el("p", { class: "note", "data-part": "note", role: "status" });
  private readonly historyDrawer: HistoryDrawer;
  private readonly now: HTMLElement;
  /** The task's request, time, Pause and Stop: over the part that scrolls while the task runs, else with its steps. */
  private readonly nowHead: HTMLElement;
  private readonly request = el("span", { class: "request", "data-part": "request" });
  private readonly elapsed = el("span", { class: "elapsed", "data-part": "elapsed" });
  private readonly sharing = el("span", { class: "tag", "data-part": "sharing" });
  private readonly nowButtons: ButtonRow;
  private readonly steps = el("ol", { class: "steps", "data-part": "steps" });
  private readonly ask: HTMLElement;
  /** Focusable only from code: where the keyboard focus goes when Show the rest goes, never an answer button. */
  private readonly question = el("p", { class: "question", "data-part": "question", tabindex: "-1" });
  private readonly questionBlock = new AskBlock("question-block", this.question);
  private readonly askPreview: Preview;
  private readonly pictureMissing = el("p", { class: "picture-missing", "data-part": "picture-missing", role: "alert" });
  private readonly screenText = new AskBlock("screen-text", el("ul", { class: "screen-lines" }));
  private readonly target = new AskBlock("target", el("p", { class: "target-text" }));
  private readonly askButtons: ButtonRow;
  /** Under the panel body, which scrolls: the buttons of a question, a pause, a guide or a result, a scroll hint over them. */
  private readonly askFoot: HTMLElement;
  private readonly scrollHint: HTMLElement;
  /** The visible words are hidden from screen readers, which hear them from `scrollHintSaid` instead. */
  private readonly scrollHintText = el("span", { class: "scroll-hint-text", "aria-hidden": "true" });
  /**
   * What a screen reader is told about scrolling: a live region that stays in the footer, so the hint coming and going
   * with the same words (a part only waiting in view, then leaving) is not said again; only new words are.
   */
  private readonly scrollHintSaid = el("p", { class: "sr-only", "data-part": "scroll-hint-said", role: "status" });
  /** The question the words in `scrollHintSaid` are about. */
  private scrollHintSaidFor = "";
  /**
   * The question whose Show the rest had the keyboard focus when its hint went for a while: it gets the focus back when
   * the hint comes back for that same question, never for another.
   */
  private showRestFocusLentFor = "";
  /**
   * It only scrolls: it sits in the hint's own line, above the answer buttons and at the opposite end from where Allow
   * appears, and the line goes when Allow comes, so pressing it again never lands on Allow.
   */
  private readonly showRest = el("button", { type: "button", class: "btn show-rest", "data-part": "show-rest" });
  private readonly body: HTMLElement;
  private readonly seenParts: SeenParts;
  /** "Show all steps" under the last step while a question is open, and the question it was unfolded for. */
  private readonly stepsMore = el("button", { type: "button", class: "steps-more", "data-part": "steps-more", "aria-expanded": "false" });
  private stepsUnfoldedFor = "";
  private last: OverlayState | null = null;
  private readonly answer = el("p", { class: "answer", "data-part": "answer" });
  private readonly detail = el("p", { class: "detail", "data-part": "detail" });
  private readonly recoveryHint = el("p", { class: "recovery-hint", "data-part": "recovery-hint" });
  private readonly result = el("div", { class: "result" }, [this.answer, this.detail, this.recoveryHint]);
  private readonly resultButtons: ButtonRow;
  /** The height the bar had room for when it was last drawn (`barRoom.ts`). */
  private room = "";
  /** The question or failure last scrolled to. */
  private broughtFor = "";

  constructor(
    private readonly emit: Emit,
    readHistory: ReadHistory,
    private readonly seeing: Seeing,
    aim: Aim,
  ) {
    this.settingsButton = this.toolButton({ type: "openPane", pane: "appearance" }, "settings", "settings");
    this.historyButton = this.toolButton({ type: "toggleDrawer", drawer: "history" }, "history", "history");
    this.collapse = this.toolButton({ type: "close" }, "collapse", "toggle");
    this.collapseRunning = this.toolButton({ type: "close" }, "collapse", "toggle");
    this.head = el("div", { class: "panel-head" }, [this.dot, this.status, this.runMode, el("span", { class: "gap" }), this.collapseRunning]);
    this.historyDrawer = new HistoryDrawer(readHistory);
    this.modeRow = el("div", { class: "modes", role: "group" }, MODES.map(({ mode, key }) => this.modeButton(mode, key)));
    this.tools = el("div", { class: "tools" }, [this.modeRow, el("span", { class: "gap" }), this.historyButton, this.settingsButton, this.collapse]);
    this.setupButton.addEventListener("click", () => emit({ type: "openWelcome" }));

    this.nowButtons = new ButtonRow(emit, aim, "right");
    this.stepsMore.addEventListener("click", () => this.unfoldSteps());
    this.askButtons = new ButtonRow(emit, aim, "left");
    this.showRest.addEventListener("click", () => this.showUnseen());
    this.scrollHint = el("div", { class: "scroll-hint", "data-part": "scroll-hint" }, [this.scrollHintText, this.showRest]);
    this.resultButtons = new ButtonRow(emit, aim, "left");
    this.askFoot = el("div", { class: "ask-foot", "data-part": "ask-foot" }, [this.askButtons.node, this.resultButtons.node, this.scrollHintSaid]);
    this.ask = el("div", { class: "ask", "data-part": "ask" }, [this.questionBlock.node, this.pictureMissing, this.screenText.node, this.target.node]);
    this.askPreview = new Preview(this.ask, () => this.pictureMissing, (id, shown) => emit({ type: "picture", id, shown }));
    this.nowHead = el("div", { class: "now-head", "data-part": "now-head" }, [this.request, this.sharing, this.elapsed, this.nowButtons.node]);
    this.now = el("section", { class: "now", "data-part": "now" }, [this.nowHead, this.steps, this.stepsMore, this.ask, this.result]);
    this.body = el("div", { class: "panel-body", "data-part": "panel-body" }, [this.now]);
    this.seenParts = new SeenParts(
      this.body,
      this.askFoot,
      seeing,
      (id, part) => emit({ type: "seen", id, part }),
      () => this.updateScrollHint(),
      () => this.askButtons.look(),
    );
    this.body.addEventListener("scroll", () => this.updateScrollHint(), { passive: true });

    // The panel itself takes the keyboard, so that Enter and the space bar press no button nobody chose.
    this.node = el("div", { class: "glass panel", "data-part": "panel", role: "region", "aria-label": BRIDGE_LABEL, tabindex: "-1" }, [
      this.head,
      this.ready,
      this.tools,
      this.demoBanner,
      this.setupBanner,
      this.note,
      this.historyDrawer.node,
      this.body,
      this.askFoot,
    ]);
    this.node.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !forInputMethod(event)) emit({ type: "close" });
    });
  }

  private toolButton(intent: Intent, drawn: IconName, key: keyof KeyLabels): HTMLButtonElement {
    const button = buttonFor({ label: "", intent, icon: drawn }, this.emit, "");
    this.hinted.push([button, key]);
    return button;
  }

  private modeButton(mode: OverlayMode, key: keyof KeyLabels): HTMLButtonElement {
    const button = el("button", { type: "button", class: "segment" }, [el("span")]);
    button.addEventListener("click", () => this.emit({ type: "setMode", mode }));
    this.modes.set(mode, button);
    this.hinted.push([button, key]);
    return button;
  }

  private unfoldSteps(): void {
    const { last } = this;
    if (last === null) return;
    const id = last.phase === "confirm" ? (last.confirm?.id ?? "") : "";
    this.stepsUnfoldedFor = this.stepsUnfoldedFor === id ? "" : id;
    this.updateSteps(last, isRunning(last.phase));
    this.seenParts.relook();
  }

  update(state: OverlayState, labels: KeyLabels): void {
    const words = wordsOf(state);
    const running = isRunning(state.phase);
    setAttr(this.dot, "data-tone", TONES[state.phase]);
    setText(this.status, words.status[state.phase]);
    // Before a task the panel says in full that it is ready.
    setShown(this.head, state.phase !== "prompt");
    setAttr(this.node, "data-running", running ? "true" : null);
    setShown(this.tools, !running);
    setText(this.runMode, words.modes[taskMode(state)].label);
    setShown(this.runMode, running);
    setShown(this.collapseRunning, running);
    for (const [button, key] of this.hinted) setHint(button, labels[key]);
    this.last = state;
    this.updateTools(state, words);
    this.updateReady(state, words);
    this.updateNotes(state, words);
    this.updateNow(state, labels);
    this.askButtons.look();
    this.bringIntoView(state);
  }

  private updateTools(state: OverlayState, words: Words): void {
    setAttr(this.modeRow, "aria-label", words.modeRow);
    for (const [mode, button] of this.modes) {
      const { label, hint, more } = words.modes[mode];
      setText(button.firstElementChild as Element, label);
      setAttr(button, "title", more === undefined ? hint : `${hint} ${more}`);
      setAttr(button, "aria-pressed", String(mode === state.mode));
    }
    setHelp(this.historyButton, words.panel.history);
    setHelp(this.settingsButton, words.panel.settings);
    setHelp(this.collapse, words.panel.collapse);
    setHelp(this.collapseRunning, words.panel.collapse);
    setAttr(this.historyButton, "aria-expanded", String(state.drawer === "history"));
    this.historyDrawer.update(state.drawer === "history", isRunning(state.phase), state.uiLocale);
  }

  /** The bar starts nothing itself: it says that Claude is to be asked, and what the person can do meanwhile. */
  private updateReady(state: OverlayState, words: Words): void {
    setText(this.readyTitle, state.claudeAllowed ? words.ready.title : words.ready.offTitle);
    setText(this.readyHow, state.claudeAllowed ? words.ready.how : words.ready.offHow);
    setText(this.readySees, words.ready.sees);
    setText(this.readyTips, tips(state, words));
    setShown(this.ready, state.phase === "prompt" && state.drawer === null);
  }

  private updateNotes(state: OverlayState, words: Words): void {
    const running = isRunning(state.phase);
    const { demoForced, setupGaps, notice, unsaved } = state;
    setText(this.demoBanner, words.demo);
    setShown(this.demoBanner, demoForced && !running);
    const missing = (["accessibility", "screen"] as const).filter((name) => setupGaps[name]).map((name) => words.permissionNames[name]);
    setText(this.setupText, words.missingPermissions(missing));
    setText(this.setupButton, words.givePermissions);
    setShown(this.setupBanner, !demoForced && hasSetupGaps(setupGaps) && !running);
    const note = [notice, unsaved === "" ? "" : words.unsaved(unsaved)].filter((part) => part !== "").join(" ");
    setText(this.note, note);
    setShown(this.note, note !== "");
  }

  /**
   * Scrolls once to a question, again when its picture is drawn, and to a failure: the steps above it can fill the
   * panel. From there on the person scrolls.
   */
  private bringIntoView(state: OverlayState): void {
    const { phase, confirm, task } = state;
    if (phase === "confirm" && confirm !== null) this.bringOnce(`${confirm.id} ${confirm.picture}`, this.ask);
    else if (phase === "failed") this.bringOnce(`failed ${task}`, this.result);
    else this.broughtFor = "";
    const room = this.node.ownerDocument.documentElement.style.getPropertyValue("--bar-height");
    if (room === this.room) return;
    this.room = room;
    const what = this.broughtFor;
    if (what !== "") this.seeing.later(() => what === this.broughtFor && this.keepInView(phase === "confirm" ? this.ask : this.result));
  }

  /** After a change of room: not where a person reads on in a question longer than the panel. */
  private keepInView(node: HTMLElement): void {
    const area = this.seeing.edges(this.body);
    const { top, bottom } = this.seeing.edges(node);
    if (bottom - top <= area.bottom - area.top || top >= area.bottom || bottom <= area.top) this.scrollTo(node);
  }

  private bringOnce(what: string, node: HTMLElement): void {
    if (what === this.broughtFor) return;
    this.broughtFor = what;
    // Not if it has gone by the time the page is laid out.
    this.seeing.later(() => what === this.broughtFor && this.scrollTo(node));
  }

  /** Scrolls the least that shows the whole of `node`, or its start when it is taller than the area. */
  private scrollTo(node: HTMLElement): void {
    const area = this.seeing.edges(this.body);
    const { top, bottom } = this.seeing.edges(node);
    const above = top - area.top;
    this.body.scrollTop += Math.min(above, Math.max(0, bottom - area.bottom));
  }

  focus(): void {
    this.node.focus();
  }

  /** Lets go of a question's picture while the panel is not on screen, where it also loses its scroll position. */
  dropPreview(): void {
    this.broughtFor = "";
    this.askPreview.update("", "", "");
    this.seenParts.forget();
  }

  /** Pause and Stop stay in view however far the panel scrolls. */
  private placeHead(running: boolean): void {
    if ((this.nowHead.parentNode === this.node) === running) return;
    if (running) this.body.before(this.nowHead);
    else this.now.prepend(this.nowHead);
  }

  private updateNow(state: OverlayState, labels: KeyLabels): void {
    const shown = state.request !== "" || state.phase === "failed";
    setShown(this.now, shown);
    setShown(this.askFoot, shown);
    const running = isRunning(state.phase);
    this.placeHead(running);
    if (!shown) return;
    setText(this.request, state.request);
    setAttr(this.request, "title", state.request);
    setText(this.elapsed, state.request === "" ? "" : elapsed(state.elapsedMs));
    const sharing = sharingLabel(state);
    setText(this.sharing, sharing);
    setShown(this.sharing, sharing !== "");
    const controls = running ? [...(state.phase === "paused" ? [] : pauseWith(state)), control("stop", state)] : [];
    this.nowButtons.update(controls, labels);
    this.updateSteps(state, running);
    this.updateAsk(state, labels);
    this.updateResult(state, labels);
  }

  /** Rows are added as steps come; earlier rows are kept, never drawn again. */
  private updateSteps(state: OverlayState, running: boolean): void {
    const rows = this.steps.children;
    const dry = wordsOf(state).modes.dry.label;
    while (rows.length > state.steps.length) rows[rows.length - 1]?.remove();
    state.steps.forEach((step, i) => {
      let row = rows[i];
      if (row === undefined) {
        row = el("li");
        this.steps.append(row);
      }
      setText(row, step.title);
      const current = running && i === state.steps.length - 1 && state.phase === "working";
      setAttr(row, "data-state", current ? "current" : "done");
      setAttr(row, "aria-current", current ? "step" : null);
      setAttr(row, "data-dry", step.dry ? dry : null);
    });
    setShown(this.steps, state.steps.length > 0);
    this.foldSteps(state);
  }

  /**
   * While a question is open, the steps are folded to the last one, so the question opens near the top of the panel
   * instead of under them; "Show all N steps" unfolds them. Nothing is scrolled, and what counts as seen is unchanged.
   */
  private foldSteps(state: OverlayState): void {
    const id = state.phase === "confirm" ? (state.confirm?.id ?? "") : "";
    const rows = [...this.steps.children] as HTMLElement[];
    const foldable = id !== "" && rows.length > 1;
    const open = foldable && this.stepsUnfoldedFor === id;
    rows.forEach((row, i) => setShown(row, !foldable || open || i === rows.length - 1));
    setShown(this.stepsMore, foldable);
    const { showLess, showAllSteps } = wordsOf(state);
    setText(this.stepsMore, open ? showLess : showAllSteps(rows.length));
    setAttr(this.stepsMore, "aria-expanded", String(open));
  }

  private updateAsk(state: OverlayState, labels: KeyLabels): void {
    let text = "";
    let buttons: ButtonSpec[] = [];
    if (state.phase === "confirm") {
      text = state.confirm?.question ?? "";
      buttons = answerButtons(state);
    } else if (state.phase === "paused") {
      text = pausedLine(state);
      buttons = state.resumable ? [control("resume", state)] : [];
    } else if (state.phase === "guiding") {
      text = [state.guide?.title ?? "", guideMeta(state)].filter((part) => part !== "").join(" · ");
      buttons = [guideButton(state)];
    }
    setShown(this.ask, text !== "");
    setText(this.question, text);
    this.updateConfirmParts(state);
    this.askButtons.update(buttons, labels);
    this.updateScrollHint();
  }

  /**
   * While Allow is withheld only because parts of a question have not been in view, says to scroll and offers
   * "Show the rest"; never while Allow is offered, before the parts were first looked for, or on a page that cannot
   * be seen.
   */
  private updateScrollHint(): void {
    const state = this.last;
    const confirm = state?.phase === "confirm" ? state.confirm : null;
    const withheld =
      state !== null &&
      confirm !== null &&
      drawnInFull(confirm) &&
      !canAllow(state) &&
      partsToSee(confirm).some((part) => !confirm.seen.includes(part));
    // Not while every part not yet seen is in view and only waiting out SEEN_AFTER_MS: there is nothing to scroll to.
    const shown =
      withheld && this.seenParts.hasLooked(confirm.id) && this.seeing.hidden?.() !== true && !this.seenParts.onlyWaiting();
    // Nothing about scrolling is left to read once Allow is offered or the question has gone.
    if (!withheld || confirm.id !== this.scrollHintSaidFor) {
      setText(this.scrollHintSaid, "");
      this.scrollHintSaidFor = withheld ? confirm.id : "";
      this.showRestFocusLentFor = "";
    }
    if (!shown) {
      if (this.scrollHint.parentNode !== null) {
        const focused = this.scrollHint.contains(this.node.ownerDocument.activeElement);
        this.scrollHint.remove();
        // Not left on the page, and not moved to an answer button: a second Enter must not answer. preventScroll, as
        // a scroll would change what is in view.
        if (focused) this.question.focus({ preventScroll: true });
        this.showRestFocusLentFor = focused && withheld ? confirm.id : "";
      }
      return;
    }
    const delta = this.towardUnseen();
    const words = wordsOf(state);
    const way: Way = delta < 0 ? "up" : delta > 0 ? "down" : "";
    const hint = (confirm.picture === "none" ? words.turnOnHint : words.scrollHint)(allowLabel(confirm, words), way);
    setText(this.scrollHintText, hint);
    setText(this.scrollHintSaid, hint);
    setText(this.showRest, words.showRest);
    if (this.scrollHint.parentNode !== this.askFoot) {
      this.askFoot.insertBefore(this.scrollHint, this.askButtons.node);
      if (this.showRestFocusLentFor === confirm.id && this.node.ownerDocument.activeElement === this.question) {
        this.showRest.focus({ preventScroll: true });
      }
      this.showRestFocusLentFor = "";
    }
    // Disabled only when nothing can be scrolled towards a part not yet seen.
    if (this.showRest.disabled !== (delta === 0)) this.showRest.disabled = delta === 0;
  }

  private towardUnseen(): number {
    const { scrollTop, scrollHeight, clientHeight } = this.body;
    return this.seenParts.towardUnseen({ up: scrollTop, down: Math.max(0, scrollHeight - clientHeight - scrollTop) }, PAGE_OVERLAP);
  }

  /**
   * Scrolls the panel body towards the first part not yet seen, up or down, one visible page at most. What counts as
   * seen is still only what the visibility check finds in view after the scroll.
   */
  private showUnseen(): void {
    this.body.scrollTop += this.towardUnseen();
  }

  /** The parts only a question has: who asks, its picture, the text in the area and the assistant's words. */
  private updateConfirmParts(state: OverlayState): void {
    const confirm = state.phase === "confirm" ? state.confirm : null;
    const words = wordsOf(state);
    this.questionBlock.setLabel(confirm === null ? "" : BRIDGE_LABEL);
    this.screenText.setLabel(words.screenText);
    this.target.setLabel(words.target);
    setText(this.pictureMissing, words.pictureMissing);
    setAttr(this.ask, "data-picture", confirm === null || confirm.picture === "none" ? null : confirm.picture);
    this.askPreview.update(confirmPreview(state), confirm?.id ?? "", words.pictureAlt);
    setShown(this.pictureMissing, confirm?.picture === "missing");
    const lines = confirm?.screenText ?? [];
    const list = this.screenText.body;
    if (JSON.stringify(lines) !== JSON.stringify([...list.children].map((item) => item.textContent))) {
      // textContent only: what was read from a window is shown as it is, never taken as markup.
      list.replaceChildren(
        ...lines.map((line) => {
          const item = el("li");
          item.textContent = line;
          return item;
        }),
      );
    }
    setShown(this.screenText.node, lines.length > 0);
    const target = confirm?.target ?? null;
    setText(this.target.body, target === null ? "" : `\u201c${target}\u201d`);
    setShown(this.target.node, target !== null);
    this.watchSeen(state);
  }

  /** Watches for the parts of a question the person has not yet had in view, once its picture, if any, is drawn. */
  private watchSeen(state: OverlayState): void {
    const confirm = state.phase === "confirm" ? state.confirm : null;
    if (confirm === null || !drawnInFull(confirm)) return this.seenParts.forget();
    const nodes: Record<AskPart, HTMLElement> = { picture: this.askPreview.drawn(), question: this.question, screenText: this.screenText.node };
    const unseen = partsToSee(confirm).filter((part) => !confirm.seen.includes(part));
    this.seenParts.watch(confirm.id, unseen.map((part) => [part, nodes[part]]));
  }

  private updateResult(state: OverlayState, labels: KeyLabels): void {
    const finished = ENDED.includes(state.phase) || state.phase === "undone";
    setShown(this.result, finished);
    markOutcome(this.result, state);
    setText(this.answer, finished ? state.message : "");
    setText(this.detail, state.phase === "failed" ? state.detail : "");
    setShown(this.detail, state.phase === "failed" && state.detail !== "");
    const recovery = recoveryFor(state);
    setText(this.recoveryHint, recovery === null ? "" : recovery.hint);
    setShown(this.recoveryHint, recovery !== null);
    this.resultButtons.update(resultButtons(state), labels);
  }
}

/**
 * A press on Stop whose button this draw took away stops the task: the browser drops the rest of that press. One on
 * Pause, when the press itself had paused the task as your hand on the mouse, still counts as Pause.
 */
function finishPress(aim: Aim, state: OverlayState, emit: Emit): void {
  // After this draw, so the state it changes is not drawn over by this one.
  const lost = aim.lost();
  if (lost === "stop" && isRunning(state.phase)) queueMicrotask(() => emit({ type: "stop" }));
  if (lost === "pause" && state.phase === "paused") queueMicrotask(() => emit({ type: "pause" }));
}

/** Draws the overlay for a state. All behaviour lives in the reducer; this only shows it. `keys` is read on every draw. */
export function createView(root: HTMLElement, emit: Emit, keys: () => KeyLabels, readHistory: ReadHistory, seeing: Seeing = PAGE_SEEING): Show {
  let pill: Pill | null = null;
  let panel: Panel | null = null;
  let focused = false;
  const aim = new Aim(root, () => seeing.now());
  const put = (node: HTMLElement): void => {
    if (root.firstChild === node) return;
    if (root.firstChild !== null) aim.swapped();
    root.replaceChildren(node);
  };

  return (state) => {
    setAttr(root, "lang", state.uiLocale);
    if (root.dataset["phase"] !== state.phase) root.dataset["phase"] = state.phase;
    if (state.phase === "idle") {
      if (root.firstChild !== null) root.replaceChildren();
      panel?.dropPreview();
      focused = false;
      return;
    }
    if (state.phase === "prompt" || state.view === "panel") {
      panel ??= new Panel(emit, readHistory, seeing, aim);
      put(panel.node);
      panel.update(state, keys());
      if (state.focused && !focused) panel.focus();
    } else {
      pill ??= new Pill(emit, aim);
      put(pill.node);
      pill.update(state, keys());
      panel?.dropPreview();
    }
    focused = state.focused;
    finishPress(aim, state, emit);
  };
}
