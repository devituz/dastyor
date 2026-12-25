import { isPreviewDataUrl, isScreenText, isTarget, type AgentEvent, type Mode, type OverlayMode } from "./protocol";
import { resolveUiLocale, type UiLocale } from "./uiLocale";
import { wordsFor, type Words } from "./words";
import type { Settings } from "../settings/api";

export type Phase =
  | "idle"
  | "prompt"
  | "thinking"
  | "working"
  | "guiding"
  | "paused"
  | "confirm"
  | "undone"
  | "done"
  | "failed"
  /** Stopped by the person or the core: says so for a few seconds, then the bar goes away. */
  | "stopped";

export interface StepRecord {
  n: number;
  title: string;
  dry: boolean;
}

export interface GuideMark {
  n: number;
  total: number;
  title: string;
  shape: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

/** The pill is one steady line; the panel shows the whole task. */
export type View = "pill" | "panel";

/** What the agent may see: every app, the one app Private mode shares, or nothing until one is picked. */
export type Sharing = { kind: "all" } | { kind: "app"; app: string } | { kind: "unpicked" };

/** The macOS permissions that are missing for running real desktop tasks. */
export interface SetupGaps {
  accessibility: boolean;
  screen: boolean;
}

export const NO_SETUP_GAPS: SetupGaps = { accessibility: false, screen: false };
export const hasSetupGaps = (gaps: SetupGaps): boolean => gaps.accessibility || gaps.screen;

type ReadSettings = Pick<Settings, "defaultView" | "privateMode" | "privateApp" | "pauseOnInput" | "uiLanguage" | "mcpEnabled">;

/** What the overlay starts with: the stored settings, or its own defaults in the browser preview, which has none. */
export const preferencesIn = (settings: (ReadSettings & Pick<Settings, "mode">) | null): Preferences =>
  settings === null ? {} : { mode: settings.mode, ...chosenIn(settings) };

/** The overlay's part of the settings, which can change while it is open. */
export type Chosen = Pick<OverlayState, "defaultView" | "sharing"> & Partial<Pick<OverlayState, "pauseOnInput" | "uiLocale" | "claudeAllowed">>;

function sharingIn({ privateMode, privateApp }: ReadSettings): Sharing {
  if (!privateMode) return { kind: "all" };
  return privateApp === null || privateApp === "" ? { kind: "unpicked" } : { kind: "app", app: privateApp };
}

export const chosenIn = (settings: ReadSettings): Chosen => ({
  defaultView: settings.defaultView,
  sharing: sharingIn(settings),
  pauseOnInput: settings.pauseOnInput,
  claudeAllowed: settings.mcpEnabled,
  uiLocale: resolveUiLocale(settings.uiLanguage),
});

/** What a failure that Dastyor itself found is about. */
type Cause = "pickApp" | "settingsUnread";

/**
 * Where a question's picture is: `none` for a question sent without one; `pending` until the panel has drawn it;
 * `shown` once it has; `missing` when it was sent but may not, or could not, be shown.
 * A question sent with a picture can be allowed only once it is `shown`, and only while the panel shows it:
 * once the panel lets go of it (collapsed, paused) it is `pending` again, to be drawn and seen anew.
 */
export type Picture = "none" | "pending" | "shown" | "missing";

/**
 * The parts of a picture question the person must have had in the panel's visible scroll area before Allow
 * appears: the picture, the question (which holds its limits: how many clicks, for how long), and the text read
 * from the window when there is any.
 */
export type AskPart = "picture" | "question" | "screenText";

/** The largest picture, in pixels each way, the overlay draws; a larger one is `missing`. */
export const PICTURE_MAX_SIDE = 1024;

export interface ConfirmRequest {
  id: string;
  /** The bridge's own words. */
  question: string;
  allow: string;
  /** A picture of what is asked about, shown under the question. Never stored anywhere else. */
  preview: string | null;
  picture: Picture;
  /** Text read from the person's window in the area, one line each. */
  screenText: string[];
  /** What the assistant says it will click, in its own words. */
  target: string | null;
  /** The parts to see that have been within the panel's visible scroll area while it was open. */
  seen: AskPart[];
  /** The view the person had before this question opened the panel, to go back to once it is answered. */
  returnTo: View | null;
  /** The pill has no room for the whole of it, or it holds a command to be run (`whole`), which is read in the panel. */
  tall: boolean;
  /** The person collapsed the panel with it: it stays on the pill until they open the panel. */
  collapsed: boolean;
}

/** What of a question must be seen in the panel before it may be allowed there. */
export function partsToSee(confirm: ConfirmRequest): AskPart[] {
  if (confirm.picture === "none") return ["question"];
  return confirm.screenText.length > 0 ? ["picture", "question", "screenText"] : ["picture", "question"];
}

/**
 * True when the open question may be allowed now. On the pill: one without a picture that the pill shows the whole of.
 * In the panel: each of its parts, a picture drawn, has been within the panel's scroll area.
 */
export function canAllow(state: OverlayState): boolean {
  const confirm = state.phase === "confirm" ? state.confirm : null;
  if (confirm === null) return false;
  if (state.view !== "panel") return !panelOnly(confirm);
  return drawnInFull(confirm) && partsToSee(confirm).every((part) => confirm.seen.includes(part));
}

/** False while a question's picture is still to be drawn, or cannot be. */
export const drawnInFull = ({ picture }: ConfirmRequest): boolean => picture === "none" || picture === "shown";

/** True when a question is allowed in the panel, never on the pill: it has a picture, or is too long for the pill. */
const panelOnly = ({ picture, tall }: ConfirmRequest): boolean => picture !== "none" || tall;

export const asksInPanel = ({ confirm }: OverlayState): boolean => confirm !== null && panelOnly(confirm);

/** What opens inside the panel. */
export type Drawer = "history";

export interface OverlayState {
  phase: Phase;
  /** The person's mode. A task that Claude asks to have done runs in it, unless Claude asked for one that clicks nothing. */
  mode: OverlayMode;
  /** The mode the task on the bar runs in, as it was when the task was sent; `null` while there is no task. */
  runsIn: OverlayMode | null;
  /** Why the last mode picked could not be saved; "" when it was. */
  unsaved: string;
  /** The task whose events are accepted. `null` means none is live. */
  task: string | null;
  /** What Claude asked to have done. */
  request: string;
  step: StepRecord | null;
  steps: StepRecord[];
  /** The pointer shown now; `guides` holds the whole sequence. */
  guide: GuideMark | null;
  guides: GuideMark[];
  guideIndex: number;
  confirm: ConfirmRequest | null;
  /** The one line the pill shows for paused, undone, done, failed and stopped. */
  message: string;
  /** What a failure is about when Dastyor itself found it; `null` for one the agent told of. */
  cause: Cause | null;
  /** True for the first seconds after a task ends: the bar shows how it ended more strongly, then settles. */
  fresh: boolean;
  detail: string;
  startedAt: number | null;
  elapsedMs: number;
  /** Which of the two views is on screen while a task is shown. */
  view: View;
  /** The view a task goes to once it is sent, chosen in settings. */
  defaultView: View;
  /** True while the bar holds the keyboard: a panel the person opened. */
  focused: boolean;
  /** The drawer open in the panel. Never over a question: it would push parts of the question out of the window. */
  drawer: Drawer | null;
  /** False while the agent itself waits for the desktop to go idle: only it can end that pause. */
  resumable: boolean;
  /** Where to return to when a pause ends. */
  resumeTo: Phase;
  /** What the agent may see, chosen in settings. */
  sharing: Sharing;
  /** The one app the current task shares, kept as it was when the task was sent. */
  shared: string | null;
  /**
   * The area agreement in force, while the bar lets the agent's clicks through: only the pill shows, and it can
   * be neither clicked nor opened. `null` when none holds.
   */
  hands: string | null;
  /** Shown on the pill when the core could not make the bar clickable again after an agreement. */
  handsNotice: string;
  /** Why the helper ended, shown on the bar for a few seconds; "" when there is nothing to say. */
  notice: string;
  /** True when the app was started with `--demo` (or `DASTYOR_FAKE=1`): the scripted agent runs, and nothing is clicked. */
  demoForced: boolean;
  /** Whether touching the mouse or keyboard pauses the agent (Settings → Privacy and safety). */
  pauseOnInput: boolean;
  /** Whether Claude may ask for tasks: nothing else starts one. */
  claudeAllowed: boolean;
  /** The same as it was when the task that runs began: the bridge takes a change up with the next task. */
  inputPauses: boolean;
  /** The permissions missing for real tasks, as the core said. */
  setupGaps: SetupGaps;
  /** The language of the bar's own words. */
  uiLocale: UiLocale;
}

export type UiAction =
  | { type: "ui/open" }
  | { type: "ui/close" }
  /** Claude asked to have this done, in the mode `asked`. */
  | { type: "ui/drive"; task: string; text: string; at: number; asked: Mode }
  /** A task that ran before this page was loaded; `mode` is absent when the core does not know it. */
  | { type: "ui/pickUp"; task: string; text: string; at: number; mode?: OverlayMode }
  | { type: "ui/stop" }
  | { type: "ui/dismiss" }
  | { type: "ui/unsaved"; reason: string }
  | { type: "ui/settingsUnread"; detail: string }
  | { type: "ui/setMode"; mode: OverlayMode }
  | { type: "ui/agentSetsMode"; mode: Mode }
  | { type: "ui/toggleDrawer"; drawer: Drawer }
  | { type: "ui/answer"; allow: boolean }
  /** The pill had no room for the whole question. */
  | { type: "ui/tallQuestion"; id: string }
  /** The panel drew the question's picture, or could not. */
  | { type: "ui/pictureShown"; id: string }
  | { type: "ui/pictureFailed"; id: string }
  /** A part of the question has been wholly within the panel's visible scroll area. */
  | { type: "ui/partSeen"; id: string; part: AskPart }
  | { type: "ui/guideNext" }
  | { type: "ui/setPreferences"; chosen: Chosen }
  | { type: "ui/setupGaps"; gaps: SetupGaps }
  | { type: "ui/tick"; at: number }
  /** The seconds after a task ended are over: the bar settles, and a stopped task's goes away. */
  | { type: "ui/settle" }
  /** The notice `text` has been shown long enough; a newer one stays. */
  | { type: "ui/noticeExpired"; text: string };

export type OverlayInput = AgentEvent | UiAction;

const RUNNING: readonly Phase[] = ["thinking", "working", "guiding", "paused", "confirm", "undone"];

export const isRunning = (phase: Phase): boolean => RUNNING.includes(phase);

export type Preferences = Partial<Pick<OverlayState, "mode" | "defaultView" | "sharing" | "demoForced" | "pauseOnInput" | "claudeAllowed" | "setupGaps" | "uiLocale">>;

export function initialState(preferences: Preferences = {}): OverlayState {
  const defaultView = preferences.defaultView ?? "pill";
  return {
    phase: "idle",
    mode: "act",
    runsIn: null,
    unsaved: "",
    task: null,
    request: "",
    step: null,
    steps: [],
    guide: null,
    guides: [],
    guideIndex: 0,
    confirm: null,
    message: "",
    cause: null,
    fresh: false,
    detail: "",
    startedAt: null,
    elapsedMs: 0,
    resumeTo: "thinking",
    resumable: true,
    sharing: { kind: "all" },
    shared: null,
    hands: null,
    handsNotice: "",
    notice: "",
    demoForced: false,
    pauseOnInput: true,
    claudeAllowed: true,
    inputPauses: true,
    setupGaps: NO_SETUP_GAPS,
    uiLocale: "uz",
    ...preferences,
    view: defaultView,
    defaultView,
    focused: false,
    drawer: null,
  };
}

/** The bar's own words, in the person's language. */
const words = (state: OverlayState): Words => wordsFor(state.uiLocale);

/** Keeps the settings a person chose; forgets everything about the task. */
const toIdle = (state: OverlayState): OverlayState => ({
  ...initialState(),
  mode: state.mode,
  defaultView: state.defaultView,
  view: state.defaultView,
  sharing: state.sharing,
  demoForced: state.demoForced,
  pauseOnInput: state.pauseOnInput,
  claudeAllowed: state.claudeAllowed,
  setupGaps: state.setupGaps,
  uiLocale: state.uiLocale,
  notice: state.notice,
});

/** A running task that was stopped says so; anything else just closes. */
function stopped(state: OverlayState): OverlayState {
  if (state.phase === "stopped") return state;
  if (!isRunning(state.phase)) return toIdle(state);
  return { ...toIdle(state), phase: "stopped", message: words(state).status.stopped, view: "pill", fresh: true };
}

/** Whether your mouse and keyboard pause the task that runs: in Act, unless Settings say otherwise (`_hands_pause` in session.py). The demo has no hands to pause for. */
export const handsPause = (state: OverlayState): boolean => state.inputPauses && taskMode(state) === "act" && !state.demoForced;

/** The mode the task on the bar runs in; the person's while there is none. */
export const taskMode = (state: OverlayState): OverlayMode => state.runsIn ?? state.mode;

/** Whether a task in this mode clicks and types. Dry run and Guide only read and show. */
const CLICKS: Readonly<Record<OverlayMode, boolean>> = { act: true, background: true, dry: false, guide: false };
export const clicks = (mode: OverlayMode): boolean => CLICKS[mode];

export const MODE_BUSY = "a task is on the bar, and the mode stays as it is until it ends. Try again then.";
export const MODE_LOOSER = "it is one that clicks nothing, and only the user can change that to act.";

/** Why another agent may not set this mode now, in words for that agent. It may never make the person's mode one that clicks. */
export function modeRefusal(state: OverlayState, asked: Mode): string | null {
  if (isRunning(state.phase)) return MODE_BUSY;
  return clicks(asked) && !clicks(state.mode) ? MODE_LOOSER : null;
}

/** An agent's plan stays a plan. What it asked to do goes by the person's mode, which may only plan or point. */
const modeFor = (state: OverlayState, asked: Mode): OverlayMode => (clicks(asked) ? state.mode : asked);

const picksMode = (state: OverlayState, mode: OverlayMode): OverlayState => (isRunning(state.phase) ? state : { ...state, mode });

/** An agent's "act" leaves a mode that clicks as it is, so Background stays Background. */
const agentSetsMode = (state: OverlayState, asked: Mode): OverlayState =>
  clicks(asked) || modeRefusal(state, asked) !== null ? state : { ...state, mode: asked };

/** Starts what Claude asked for, over whatever an earlier task left on the bar. It takes no keyboard. */
function drive(state: OverlayState, action: Extract<UiAction, { type: "ui/drive" }>): OverlayState {
  const request = action.text.trim();
  if (isRunning(state.phase) || request === "") return state;
  const { sharing } = state;
  if (sharing.kind === "unpicked") {
    const { pickApp: message, pickAppDetail: detail } = words(state);
    return { ...toIdle(state), phase: "failed", request, message, detail, cause: "pickApp" };
  }
  return {
    ...toIdle(state),
    phase: "thinking",
    task: action.task,
    request,
    runsIn: modeFor(state, action.asked),
    inputPauses: state.pauseOnInput,
    startedAt: action.at,
    shared: sharing.kind === "app" ? sharing.app : null,
  };
}

/** The page was loaded again in the middle of a task: it shows the task, and takes no keyboard. */
function pickUp(state: OverlayState, { task, text, at, mode = state.mode }: Extract<UiAction, { type: "ui/pickUp" }>): OverlayState {
  if (state.task !== null) return state;
  const shared = state.sharing.kind === "app" ? state.sharing.app : null;
  return { ...toIdle(state), phase: "thinking", runsIn: mode, inputPauses: state.pauseOnInput, task, request: text, startedAt: at, shared };
}

/** A guide the agent has finished explaining, its pointers still on screen while the person goes through them. */
export const guideFinished = (state: OverlayState): boolean => state.phase === "guiding" && state.message !== "";

/** True once no more pointers can come: the known total is shown, or the agent has finished. */
export function guideComplete(state: OverlayState): boolean {
  const total = state.guide?.total ?? 0;
  if (total > 0) return state.guides.length >= total;
  return state.message !== "";
}

function nextGuide(state: OverlayState): OverlayState {
  if (state.phase !== "guiding") return state;
  const guideIndex = state.guideIndex + 1;
  const guide = state.guides[guideIndex];
  if (guide !== undefined) return { ...state, guideIndex, guide };
  return guideComplete(state) ? endGuide(state) : state;
}

const endGuide = (state: OverlayState): OverlayState =>
  ended({ ...state, phase: "done", guides: [], guideIndex: 0, message: state.message || words(state).guideFinished });

function addGuide(state: OverlayState, mark: GuideMark): OverlayState {
  const guides = [...state.guides, mark];
  return { ...state, phase: "guiding", guides, guide: guides[state.guideIndex] ?? mark };
}

function finish(state: OverlayState, summary: string): OverlayState {
  if (state.phase === "guiding") return { ...state, message: summary || words(state).guideFinished };
  return ended({ ...state, phase: "done", message: summary, detail: "" });
}

/** The end of a task that ran to it. */
const ended = (state: OverlayState): OverlayState => ({ ...state, fresh: true, guide: null, confirm: null });

function open(state: OverlayState): OverlayState {
  // While the bar lets clicks through, nothing the person could not click may open over the area.
  if (state.hands !== null) return state;
  const opened = { view: "panel", focused: true } as const;
  if (state.phase === "idle" || state.phase === "stopped") return { ...toIdle(state), ...opened, phase: "prompt" };
  return { ...state, ...opened };
}

function close(state: OverlayState): OverlayState {
  if (state.phase === "prompt") return toIdle(state);
  if (state.phase === "idle" || (state.view === "pill" && !state.focused)) return state;
  return { ...keepChosenView(state), view: "pill", focused: false };
}

function settled(state: OverlayState): OverlayState {
  if (state.phase === "stopped") return toIdle(state);
  return state.fresh ? { ...state, fresh: false } : state;
}

/** Stays until it is dismissed. The controller holds it back while a task has the bar. */
const settingsUnread = (state: OverlayState, detail: string): OverlayState => ({
  ...toIdle(state), phase: "failed", message: words(state).settingsUnread, detail, cause: "settingsUnread", view: "panel", focused: state.focused,
});

function answered(state: OverlayState, allow: boolean): OverlayState {
  if (state.phase !== "confirm" || (allow && !canAllow(state))) return state;
  return { ...state, phase: "thinking", confirm: null, view: viewAfterQuestion(state, state.confirm) };
}

const ticked = (state: OverlayState, at: number): OverlayState =>
  isRunning(state.phase) && state.startedAt !== null ? { ...state, elapsedMs: Math.max(0, at - state.startedAt) } : state;

function reduceAction(state: OverlayState, action: UiAction): OverlayState {
  switch (action.type) {
    case "ui/open":
      return open(state);
    case "ui/close":
      return close(state);
    case "ui/drive":
      return drive(state, action);
    case "ui/pickUp":
      return pickUp(state, action);
    case "ui/stop":
      return stopped(state);
    case "ui/dismiss":
      return toIdle(state);
    case "ui/unsaved":
      return { ...state, unsaved: action.reason };
    case "ui/settingsUnread":
      return settingsUnread(state, action.detail);
    case "ui/setMode":
      return picksMode(state, action.mode);
    case "ui/agentSetsMode":
      return agentSetsMode(state, action.mode);
    case "ui/toggleDrawer":
      return { ...state, drawer: state.drawer === action.drawer ? null : action.drawer };
    case "ui/answer":
      return answered(state, action.allow);
    case "ui/tallQuestion":
      return tallQuestion(state, action.id);
    case "ui/pictureShown":
    case "ui/pictureFailed":
      return pictureDrawn(state, action.id, action.type === "ui/pictureShown" ? "shown" : "missing");
    case "ui/partSeen":
      return partSeen(state, action.id, action.part);
    case "ui/guideNext":
      return nextGuide(state);
    case "ui/setPreferences":
      return { ...state, ...action.chosen };
    case "ui/setupGaps":
      return { ...state, setupGaps: action.gaps };
    case "ui/tick":
      return ticked(state, action.at);
    case "ui/settle":
      return settled(state);
    case "ui/noticeExpired":
      return state.notice === action.text ? { ...state, notice: "" } : state;
  }
}

/** The person collapsed the panel a question opened: from then on the view is theirs, kept once it is answered. */
const keepChosenView = (state: OverlayState): OverlayState =>
  state.confirm === null ? state : { ...state, confirm: { ...state.confirm, returnTo: null, collapsed: true } };

/** Once a question is over, the panel it opened goes back to the view before. */
const viewAfterQuestion = (state: OverlayState, asked: ConfirmRequest | null): View => asked?.returnTo ?? state.view;

/** True while the panel is on screen with the open question in it, so its picture can be in the page. */
const panelShowsQuestion = (state: OverlayState): boolean => state.phase === "confirm" && state.view === "panel";

/** Once missing, a picture stays missing: only a new question can bring the allow button back. */
function pictureDrawn(state: OverlayState, id: string, picture: "shown" | "missing"): OverlayState {
  const { confirm } = state;
  if (confirm === null || confirm.id !== id || confirm.picture === "none" || confirm.picture === "missing") return state;
  if (!panelShowsQuestion(state) || confirm.picture === picture) return state;
  return { ...state, confirm: { ...confirm, picture } };
}

/** A question too long for the pill opens the panel, as one with a picture does, and goes back to the pill once answered. */
function tallQuestion(state: OverlayState, id: string): OverlayState {
  const { confirm, view } = state;
  if (confirm === null || confirm.id !== id || view === "panel") return state;
  const known = { ...confirm, tall: true };
  return confirm.collapsed ? { ...state, confirm: known } : { ...state, view: "panel", confirm: { ...known, returnTo: view } };
}

/** A part counts as seen only for the open question, while the panel shows it, with its picture drawn if it has one. */
function partSeen(state: OverlayState, id: string, part: AskPart): OverlayState {
  const { confirm } = state;
  if (confirm === null || confirm.id !== id || !drawnInFull(confirm) || !panelShowsQuestion(state)) return state;
  if (confirm.seen.includes(part)) return state;
  return { ...state, confirm: { ...confirm, seen: [...confirm.seen, part] } };
}

/**
 * A picture the panel no longer shows (collapsed to the pill, or the question paused) is let go of by the view:
 * it goes back to `pending` and nothing of it counts as seen until it is drawn and seen again.
 */
function letGoOfPicture(state: OverlayState): OverlayState {
  const { confirm } = state;
  if (confirm === null || panelShowsQuestion(state)) return state;
  if (confirm.picture !== "shown" && confirm.seen.length === 0) return state;
  return { ...state, confirm: { ...confirm, picture: confirm.picture === "shown" ? "pending" : confirm.picture, seen: [] } };
}

function confirmOf(event: Extract<AgentEvent, { type: "confirm" }>, view: View): ConfirmRequest {
  // Text sent but past its limits makes the question one whose parts cannot all be shown: never "no text".
  const broken =
    (event.screen_text !== undefined && !isScreenText(event.screen_text)) || (event.target !== undefined && !isTarget(event.target));
  const sent = event.preview !== undefined || broken;
  const preview = sent && !broken && isPreviewDataUrl(event.preview) ? event.preview : null;
  const whole = event.whole === true;
  const picture = !sent ? "none" : preview === null ? "missing" : "pending";
  return {
    id: event.id,
    question: event.question,
    allow: event.allow,
    preview,
    picture,
    screenText: isScreenText(event.screen_text) ? [...event.screen_text] : [],
    target: isTarget(event.target) ? event.target : null,
    seen: [],
    returnTo: (picture !== "none" || whole) && view !== "panel" ? view : null,
    tall: whole,
    collapsed: false,
  };
}

function reduceTaskEvent(state: OverlayState, event: Exclude<AgentEvent, { type: "hands" | "helper_ended" }>): OverlayState {
  if (event.task !== state.task || !isRunning(state.phase)) return state;
  switch (event.type) {
    // Once a guide is on screen it stays there while the agent goes on looking and thinking.
    // A pause stays on screen until "resumed": the step under way when it began may still finish, and comes back after it.
    case "thinking":
      if (state.phase === "paused") return state.resumeTo === "guiding" ? state : { ...state, resumeTo: "thinking" };
      return state.phase === "guiding" ? state : { ...state, phase: "thinking" };
    case "step": {
      const step = { n: event.n, title: event.title, dry: event.dry };
      if (state.phase === "paused") {
        const resumeTo = state.resumeTo === "guiding" ? "guiding" : "working";
        return { ...state, resumeTo, step, steps: [...state.steps, step] };
      }
      const phase = state.phase === "guiding" ? "guiding" : "working";
      return { ...state, phase, step, steps: [...state.steps, step] };
    }
    case "guide": {
      const { type: _type, task: _task, ...mark } = event;
      return addGuide(state, mark);
    }
    case "confirm": {
      const asked = confirmOf(event, state.view);
      // A question that follows one that opened the panel goes back to the same view.
      const confirm = { ...asked, returnTo: asked.returnTo ?? state.confirm?.returnTo ?? null };
      // One with a picture or a command is answered in the panel, where the picture, its text and the whole question show.
      return { ...state, phase: "confirm", confirm, view: panelOnly(confirm) ? "panel" : state.view };
    }
    case "paused":
      return {
        ...state,
        phase: "paused",
        message: event.reason,
        resumable: event.resumable,
        resumeTo: state.phase === "paused" ? state.resumeTo : state.phase,
      };
    case "resumed":
      return state.phase === "paused" ? { ...state, phase: state.resumeTo, message: "" } : state;
    case "keys":
    case "pointer":
      return state;
    case "undone":
      return { ...state, phase: "undone", message: event.summary };
    case "done":
      return finish(state, event.summary);
    case "failed":
      return ended({ ...state, phase: "failed", message: event.reason, detail: event.detail });
    case "stopped":
      return stopped(state);
  }
}

const isUiAction = (input: OverlayInput): input is UiAction => input.type.startsWith("ui/");

/** Events of the task that end the agreement; the core puts the bar back before they come, and so does this. */
const ENDS_HANDS: readonly AgentEvent["type"][] = ["confirm", "failed", "done", "stopped", "paused"];

/** True while the open question is shown, or paused on. */
const asking = (state: OverlayState): boolean =>
  state.phase === "confirm" || (state.phase === "paused" && state.resumeTo === "confirm");

function reduceHands(state: OverlayState, event: Extract<AgentEvent, { type: "hands" }>): OverlayState {
  const noticed = event.notice === undefined ? state : { ...state, handsNotice: event.notice };
  if (event.state === "free") return noticed.hands === event.agreement ? { ...noticed, hands: null } : noticed;
  // Never over a question: its buttons could not be clicked.
  if (event.task !== state.task || !isRunning(state.phase) || asking(state)) return noticed;
  return { ...keepChosenView(noticed), hands: event.agreement, view: "pill", focused: false };
}

/** A drawer shows only in the panel, and gives way to a question. */
function closeDrawer(state: OverlayState): OverlayState {
  const panel = state.phase === "prompt" || (state.phase !== "idle" && state.view === "panel");
  return state.drawer === null || (panel && state.phase !== "confirm") ? state : { ...state, drawer: null };
}

/** What must hold after every change of phase or view. */
const settle = (state: OverlayState): OverlayState => closeDrawer(letGoOfPicture(state));

/** The whole behaviour of the overlay: what it shows after each thing that happens. */
export function reduce(state: OverlayState, input: OverlayInput): OverlayState {
  if (isUiAction(input)) return settle(reduceAction(state, input));
  if (input.type === "helper_ended") return { ...state, notice: input.reason };
  if (input.type === "hands") return settle(reduceHands(state, input));
  // The bar takes clicks again before a question or an ending is shown.
  const ready = ENDS_HANDS.includes(input.type) && input.task === state.task && state.hands !== null ? { ...state, hands: null } : state;
  return settle(closeStaleConfirm(ready.confirm, reduceTaskEvent(ready, input)));
}

/**
 * A question is open only while it is asked, or paused on; once the task moves on, it and its picture go, and the
 * view it opened goes back to the one the person had.
 */
function closeStaleConfirm(before: ConfirmRequest | null, state: OverlayState): OverlayState {
  if (state.phase === "confirm" || (state.phase === "paused" && state.resumeTo === "confirm")) return state;
  const view = state.phase === "idle" ? state.view : viewAfterQuestion(state, before);
  if (state.confirm === null && view === state.view) return state;
  return { ...state, confirm: null, view };
}
