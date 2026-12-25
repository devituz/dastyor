// The first-run window: one page per missing permission, then how to start.
// Pages that are already done are left out, and a permission page moves on by itself once
// the permission is turned on in System Settings.
import { reasonOf } from "../core/reason";
import { resolveUiLocale } from "../core/uiLocale";
import type { Settings } from "../settings/api";
import { el } from "../ui/dom";
import { welcomeWords, type WelcomeWords } from "./welcomeWords";

export interface Permissions {
  accessibility: boolean;
  screen: boolean;
}

/** What the window follows of the settings: its language, and the safety choices it tells the person about. */
export type WelcomeSettings = Pick<Settings, "uiLanguage" | "pauseOnInput" | "confirmRisky" | "confirmAll">;

/** Everything the welcome window needs from the core. */
export interface WelcomeApi {
  /** Rejects with a message a person can read when the helper is not set up. */
  permissions(): Promise<Permissions>;
  /** Opens System Settings at the first missing permission, with the helper's guide beside it. */
  openGuide(): Promise<void>;
  /** Forgets what macOS granted the helper for this permission, so it can be turned on again. */
  resetPermission(permission: PermissionStep): Promise<void>;
  settings(): Promise<WelcomeSettings>;
  /** Hears each time settings were saved, whichever window saved them. */
  watchSettings(changed: (next: WelcomeSettings) => void): void;
  /** The keys that open the bar, as this system writes them. */
  openShortcut(): Promise<string>;
  /** Closes the welcome window; when `openBar` is true, opens the bar right away. */
  close(openBar: boolean): void;
}

export interface Timer {
  every(ms: number, fn: () => void): () => void;
  after(ms: number, fn: () => void): void;
}

export const browserTimer: Timer = {
  every: (ms, fn) => {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
  after: (ms, fn) => void setTimeout(fn, ms),
};

/** How often a permission page asks whether the permission was turned on. */
export const POLL_MS = 1000;
/** How long "Done" shows before the next page. */
export const ADVANCE_MS = 600;
/** How long a permission page waits before it offers to reset a switch that is on but grants nothing. */
export const STALE_MS = 15000;
/** The helper that System Settings lists, since it is what sees and clicks. */
const HELPER = "Dastyor Helper";

export type PermissionStep = "accessibility" | "screen";
export type Step = PermissionStep | "ready";
const PERMISSIONS: readonly PermissionStep[] = ["accessibility", "screen"];

export async function createWelcomeView(root: HTMLElement, api: WelcomeApi, timer: Timer = browserTimer): Promise<void> {
  let settings = await api.settings();
  const words = (): WelcomeWords => welcomeWords(resolveUiLocale(settings.uiLanguage));
  let granted: Permissions;
  try {
    granted = await api.permissions();
  } catch (error) {
    const t = words();
    root.lang = resolveUiLocale(settings.uiLanguage);
    root.replaceChildren(
      el("main", { class: "welcome" }, [
        el("h1", {}, [t.errorTitle]),
        el("p", {}, [reasonOf(error)]),
        actions(button(t.close, "primary", () => api.close(false))),
      ]),
    );
    return;
  }
  const shortcut = await api.openShortcut();
  const missing = (): PermissionStep[] => PERMISSIONS.filter((permission) => !granted[permission]);

  const steps: Step[] = [...missing(), "ready"];
  let index = 0;
  let revision = 0;
  let stopPolling: () => void = () => {};

  /** The page before this one whose permission is still missing. */
  const previousIndex = (): number | null => {
    const before = steps.slice(0, index).filter((step) => step !== "ready" && !granted[step]).at(-1);
    return before === undefined ? null : steps.indexOf(before);
  };

  const goTo = (target: number): void => {
    stopPolling();
    stopPolling = () => {};
    index = target;
    render();
  };
  const next = (): void => goTo(index + 1);
  const back = (): HTMLButtonElement[] => {
    if (previousIndex() === null) return [];
    const goBack = (): void => {
      const target = previousIndex(); // the permission may have been given since the button was drawn
      if (target !== null) goTo(target);
    };
    return [button(words().back, "", goBack)];
  };

  function progress(step: Step): HTMLElement {
    const t = words();
    const label = step === "ready" && missing().length > 0 ? t.almostSetTitle : t.steps[step];
    return el("div", { class: "progress" }, [
      el("span", { class: "dots", "aria-hidden": "true" }, steps.map((_, i) => el("span", { class: i === index ? "dot on" : i < index ? "dot past" : "dot" }))),
      t.progress(index + 1, steps.length, label),
    ]);
  }

  function permissionPage(step: PermissionStep): HTMLElement[] {
    const pageRevision = revision;
    const isCurrent = (): boolean => pageRevision === revision;
    const t = words();
    const status = el("p", { class: "status", role: "status" }, [el("span", { class: "spinner" }), t.waitingFor(t.steps[step])]);
    const backButtons = back();
    stopPolling = timer.every(POLL_MS, () => {
      api.permissions().then(
        (now) => {
          if (!isCurrent()) return;
          granted = now;
          for (const b of backButtons) b.hidden = previousIndex() === null;
          if (!now[step]) return;
          stopPolling();
          status.replaceChildren(el("span", { class: "ok" }, [t.given]));
          timer.after(ADVANCE_MS, () => isCurrent() && next());
        },
        () => {}, // asked again a second later
      );
    });
    const stale = el("div", { class: "stale" });
    timer.after(STALE_MS, () => {
      if (isCurrent() && !granted[step]) stale.replaceChildren(...staleOffer(api, step, t));
    });
    return [
      el("h1", {}, [t.titles[step]]),
      el("p", {}, [t.bodies[step](HELPER)]),
      actions(button(t.openSystemSettings, "primary", () => void api.openGuide()), button(t.notNow, "", next), ...backButtons),
      status,
      el("p", { class: "hint" }, [t.dragHint]),
      stale,
    ];
  }

  function readyPage(): HTMLElement[] {
    const t = words();
    const gaps = missing();
    const [first] = gaps;
    if (first === undefined) return [el("h1", {}, [t.readyTitle]), tips(shortcut, settings, t), actions(button(t.start, "primary", () => api.close(true)))];
    return [
      el("h1", {}, [t.almostSetTitle]),
      el("p", {}, [t.almostSet(gaps.map((gap) => t.steps[gap]))]),
      tips(shortcut, settings, t),
      actions(
        button(t.finishPermissions, "primary", () => goTo(steps.indexOf(first))),
        button(t.start, "", () => api.close(true)),
        ...back(),
      ),
    ];
  }

  function render(): void {
    revision += 1;
    const step = steps[index] as Step;
    const brand = el("div", { class: "welcome-brand" }, [
      el("img", { src: "/brand/logo.svg", alt: "", width: "22", height: "22" }),
      el("span", {}, ["Dastyor"]),
    ]);
    root.lang = resolveUiLocale(settings.uiLanguage);
    root.replaceChildren(el("main", { class: "welcome" }, [brand, progress(step), ...(step === "ready" ? readyPage() : permissionPage(step))]));
    document.documentElement.scrollTop = 0;
  }

  api.watchSettings((next) => {
    settings = next;
    goTo(index);
  });
  render();
}

/** How to begin, pause and stop, and when the person is asked: as their safety settings are now. */
function tips(shortcut: string, { pauseOnInput, confirmRisky, confirmAll }: WelcomeSettings, t: WelcomeWords): HTMLElement {
  const [beforeOpen, afterOpen] = t.openTip;
  const [beforeEsc, afterEsc] = pauseOnInput ? t.pauseTipOn : t.pauseTipOff;
  return el("ul", { class: "how", "data-part": "tips" }, [
    el("li", {}, [t.ask]),
    el("li", {}, [beforeOpen, el("kbd", {}, [shortcut]), afterOpen]),
    el("li", {}, [beforeEsc, el("kbd", {}, ["Esc"]), afterEsc]),
    el("li", {}, [confirmAll ? t.askAllTip : confirmRisky ? t.askRiskyTip : t.askOffTip]),
  ]);
}

/** What a permission page shows when its switch may be on for another build of the helper. */
function staleOffer(api: WelcomeApi, step: PermissionStep, t: WelcomeWords): HTMLElement[] {
  const note = el("p", { class: "hint" }, [t.staleHint(HELPER)]);
  const error = el("p", { class: "alert", role: "alert" });
  const reset = button(t.reset, "", () => void run());
  async function run(): Promise<void> {
    reset.disabled = true;
    error.textContent = "";
    try {
      await api.resetPermission(step);
      note.textContent = t.wasReset(HELPER);
      await api.openGuide();
    } catch (failure) {
      error.textContent = reasonOf(failure);
    }
    reset.disabled = false;
  }
  return [note, actions(reset), error];
}

function button(label: string, kind: string, onClick: () => void): HTMLButtonElement {
  const node = el("button", { type: "button", class: kind ? `btn ${kind}` : "btn" }, [label]);
  node.addEventListener("click", onClick);
  return node;
}

const actions = (...buttons: HTMLElement[]): HTMLElement => el("div", { class: "actions" }, buttons);
