import {
  canAllow,
  initialState,
  isRunning,
  modeRefusal,
  reduce,
  taskMode,
  type Chosen,
  type OverlayInput,
  type OverlayState,
  type Phase,
  type Preferences,
  type SetupGaps,
} from "../core/overlayState";
import { agentMode, parseEvent, type AgentCommand, type AgentEvent, type Mode, type OverlayMode } from "../core/protocol";
import type { AgentTransport } from "../transport/transport";
import type { Intent, Pane } from "../core/intent";
import { reasonOf } from "../core/reason";
import { routeShortcut } from "../core/shortcutRouter";

const TICK_MS = 1000;
/** How long the bar shows how a task ended before it settles; a stopped task's then goes away. */
export const NOTICE_MS = 4000;
/** The same for a finished task: its result is there to read. */
export const RESULT_MS = 8000;
/** How long the bar says why the helper ended. */
export const HELPER_NOTICE_MS = 4000;

/** The task that runs, as the core tells a page that was loaded again (src-tauri/src/live_task.rs). */
export interface LiveTask {
  command: { task: string; text: string; mode?: Mode; background?: boolean };
  elapsedMs: number;
  events: unknown[];
}

export interface ControllerDeps {
  transport: AgentTransport;
  render: (state: OverlayState) => void;
  clock: () => number;
  newTaskId: () => string;
  /** Shows the Settings window on a pane; the overlay itself does not change. */
  openPane: (pane: Pane) => void;
  /** Opens the first-run window, where the permissions are given. */
  openWelcome?: () => void;
  /** Tells the core the overlay did not take up a waiting request, so that the agent hears it now. */
  declineRemote?: (request: string) => void;
  /** Tells the agent whose request to set the mode this is that it was taken (null), or why not. */
  answerMode?: (request: string, refusal: string | null) => void;
  /** Saves the mode the person picked, for the next start. */
  keepMode?: ((mode: OverlayMode) => Promise<void>) | undefined;
  preferences?: Preferences;
  /** What the core has yet to say about a settings file it could not read; it says it once. */
  unreadSettings?: (() => Promise<string | null>) | undefined;
}

/** The first key of the pause shortcut may pause the task by itself: its last key, no later than this, means Pause. */
export const PAUSE_KEY_MS = 1000;

/** Nothing is on the bar that the card about the settings would cover. */
const RESTS: readonly Phase[] = ["idle", "prompt"];
const onCard = (state: OverlayState): boolean => state.cause === "settingsUnread";
const takesCard = (state: OverlayState): boolean => RESTS.includes(state.phase) || onCard(state);

/** Joins the three parts: intents and agent events go into the reducer; the result is drawn. */
export class Controller {
  private state: OverlayState;
  /** When the task was paused by your hands; null when Pause did it. */
  private pausedAt: number | null = null;
  /** Stands for that pause until the task is paused another time, whatever has been pressed since. */
  private unaskedPause: object | null = null;
  /** The task Pause was pressed for, until the bridge says "paused". */
  private pauseAsked: string | null = null;
  /** When the task shown last ended, while the bar still shows it fresh. */
  private endedAt: number | null = null;
  /** What the core said about the settings, until the person dismisses the card. */
  private unread: string | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly unsubscribe: () => void;
  private readonly ticker: ReturnType<typeof setInterval>;

  constructor(private readonly deps: ControllerDeps) {
    this.state = initialState(deps.preferences ?? {});
    this.unsubscribe = deps.transport.onEvent((event) => {
      this.notePause(event);
      this.apply(event);
      if (event.type === "helper_ended") this.expireNotice(event.reason);
    });
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    deps.render(this.state);
  }

  get current(): OverlayState {
    return this.state;
  }

  get pausedUnasked(): object | null {
    return this.unaskedPause;
  }

  /** The global hotkey: opens the panel and takes the keyboard, or lets go of it again. */
  toggle(): void {
    const intent = routeShortcut("toggle", this.state);
    if (intent !== null) this.handle(intent);
  }

  /** Says that the settings file could not be read. While a task or its result has the bar, that waits. */
  async tellUnreadSettings(): Promise<void> {
    const ask = this.deps.unreadSettings;
    if (ask === undefined || !takesCard(this.state)) return;
    try {
      const said = await ask();
      if (said !== null) this.unread = said;
    } catch (error) {
      console.error("Dastyor: could not ask about the settings file", error);
    }
    if (this.unread !== null && takesCard(this.state)) this.apply({ type: "ui/settingsUnread", detail: this.unread });
  }

  /** Updates which permissions are missing for real tasks, as reported by the core. */
  setSetupGaps(gaps: SetupGaps): void {
    this.apply({ type: "ui/setupGaps", gaps });
  }

  /** Shows the task that ran before this page was loaded, as far as it has come. */
  pickUp({ command, elapsedMs, events }: LiveTask): void {
    const mode = command.background ? "background" : command.mode;
    const at = this.deps.clock() - elapsedMs;
    this.apply({ type: "ui/pickUp", task: command.task, text: command.text, at, ...(mode === undefined ? {} : { mode }) });
    for (const line of events) {
      const event = parseEvent(JSON.stringify(line));
      if (event !== null) this.apply(event);
    }
  }

  handle(intent: Intent): void {
    switch (intent.type) {
      case "open":
      case "close":
      case "dismiss":
      case "guideNext":
        return this.apply({ type: `ui/${intent.type}` });
      case "drive":
        return this.drive(intent.text, intent.mode, intent.remote);
      case "declineRemote":
        return this.deps.declineRemote?.(intent.request);
      case "stop":
        return this.stop();
      case "pause":
        return this.pause();
      case "resume":
        return intent.byKey === true && this.pausedJustNow() ? this.pause() : this.resume();
      case "setMode":
        return this.setMode(intent.mode);
      case "agentSetsMode":
        return this.agentSetsMode(intent.mode, intent.request);
      case "answer":
        return this.answer(intent.allow);
      case "picture":
        return this.apply({ type: intent.shown ? "ui/pictureShown" : "ui/pictureFailed", id: intent.id });
      case "seen":
        return this.apply({ type: "ui/partSeen", id: intent.id, part: intent.part });
      case "tallQuestion":
        return this.apply({ type: "ui/tallQuestion", id: intent.id });
      case "setPreferences":
        return this.setPreferences(intent.chosen);
      case "toggleDrawer":
        return this.apply({ type: "ui/toggleDrawer", drawer: intent.drawer });
      case "openPane":
        return this.deps.openPane(intent.pane);
      case "openWelcome":
        return this.deps.openWelcome?.();
    }
  }

  dispose(): void {
    this.unsubscribe();
    clearInterval(this.ticker);
    clearTimeout(this.noticeTimer);
  }

  private apply(input: OverlayInput): void {
    const next = reduce(this.state, input);
    if (next === this.state) return;
    if (next.fresh && !this.state.fresh) this.endedAt = this.deps.clock();
    if (onCard(this.state) && input.type === "ui/dismiss") this.unread = null;
    const before = this.state.phase;
    this.state = next;
    this.deps.render(next);
    // The bar is free again: there may be something to say about the settings.
    if (before !== next.phase && RESTS.includes(next.phase)) void this.tellUnreadSettings();
  }

  /** The newest notice gets its own full time; an older timer would clear the same words early. */
  private expireNotice(text: string): void {
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.apply({ type: "ui/noticeExpired", text }), HELPER_NOTICE_MS);
  }

  /**
   * Takes up what Claude asked for: the steps then come from Claude through MCP. The command names the waiting request
   * it takes up, or the core hears that it was not taken.
   */
  private drive(text: string, asked: Mode, remote?: string): void {
    const before = this.state;
    this.apply({ type: "ui/drive", task: this.deps.newTaskId(), text, at: this.deps.clock(), asked });
    const { task, request, cause } = this.state;
    const taken = this.state !== before && task !== null;
    if (!taken && remote !== undefined) this.deps.declineRemote?.(remote);
    // Private mode holds every task back until an app is picked.
    if (this.state !== before && cause === "pickApp") this.deps.openPane("privacy");
    if (!taken) return;
    // Background goes as Act that leaves the app where it is (`agentMode`): the bridge's gate and pauses are Act's.
    this.deps.transport.send({ type: "drive", task, text: request, ...agentMode(taskMode(this.state)), ...(remote === undefined ? {} : { remote }) });
  }

  /** The person's pick is kept for the next start. While a task runs, none is taken. */
  private setMode(mode: OverlayMode): void {
    if (isRunning(this.state.phase)) return;
    this.apply({ type: "ui/setMode", mode });
    const say = (reason: string): void => this.apply({ type: "ui/unsaved", reason });
    this.deps.keepMode?.(mode).then(() => say(""), (error: unknown) => say(reasonOf(error)));
  }

  private agentSetsMode(mode: Mode, request?: string): void {
    const refusal = modeRefusal(this.state, mode);
    this.apply({ type: "ui/agentSetsMode", mode });
    if (request !== undefined) this.deps.answerMode?.(request, refusal);
  }

  private setPreferences(chosen: Chosen): void {
    this.apply({ type: "ui/setPreferences", chosen });
  }

  private pause(): void {
    if (this.state.phase === "paused") this.pausedAt = null; // the pause stays, now as Pause's own
    else this.pauseAsked = this.state.task;
    this.sendForTask((task) => ({ type: "pause", task }));
  }

  /** Whether the task was paused, and not from here, too short a time ago for this press to be an answer to it. */
  private pausedJustNow(): boolean {
    return this.pausedAt !== null && this.deps.clock() - this.pausedAt < PAUSE_KEY_MS;
  }

  /** Remembers when the task was paused by something else than Pause. */
  private notePause(event: AgentEvent): void {
    if (event.type !== "paused" || event.task !== this.state.task) return;
    if (this.pauseAsked === event.task) this.pausedAt = this.unaskedPause = null;
    else if (this.state.phase !== "paused") {
      this.pausedAt = this.deps.clock();
      this.unaskedPause = {};
    }
    this.pauseAsked = null;
  }

  private resume(): void {
    this.sendForTask((task) => ({ type: "resume", task }));
  }

  private stop(): void {
    if (isRunning(this.state.phase)) this.sendForTask((task) => ({ type: "stop", task }));
    this.apply({ type: "ui/stop" });
  }

  private answer(allow: boolean): void {
    const { confirm } = this.state;
    if (confirm === null) return;
    // No allow goes out for a question whose picture is not on screen, whoever asks.
    if (allow && !canAllow(this.state)) return;
    this.sendForTask((task) => ({ type: "answer", task, id: confirm.id, allow }));
    this.apply({ type: "ui/answer", allow });
  }

  private tick(): void {
    const now = this.deps.clock();
    if (isRunning(this.state.phase)) this.apply({ type: "ui/tick", at: now });
    else if (this.state.fresh && this.endedAt !== null && now - this.endedAt >= (this.state.phase === "done" ? RESULT_MS : NOTICE_MS)) this.apply({ type: "ui/settle" });
  }

  private sendForTask(command: (task: string) => AgentCommand): void {
    if (this.state.task !== null) this.deps.transport.send(command(this.state.task));
  }
}
