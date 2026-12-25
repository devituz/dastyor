// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { createWelcomeView, STALE_MS, type Permissions, type WelcomeApi, type WelcomeSettings } from "../src/welcome/welcomeView";

const NONE: Permissions = { accessibility: false, screen: false };
const ALL: Permissions = { accessibility: true, screen: true };

class FakeApi implements WelcomeApi {
  granted: Permissions = { ...NONE };
  guides = 0;
  /** What the window was closed with: whether the bar opens. */
  closedWith: boolean[] = [];
  failCheck = false;
  permissions = async (): Promise<Permissions> => {
    if (this.failCheck) throw new Error("Couldn't check permissions: the helper ended.");
    return { ...this.granted };
  };
  openGuide = async (): Promise<void> => void this.guides++;
  resets: string[] = [];
  failReset = false;
  resetPermission = async (permission: "accessibility" | "screen"): Promise<void> => {
    if (this.failReset) throw new Error("tccutil: Failed to reset Accessibility approval status");
    this.resets.push(permission);
  };
  /** The core's defaults, but in English. */
  kept: WelcomeSettings = { uiLanguage: "en", pauseOnInput: true, confirmRisky: true, confirmAll: false };
  settings = async (): Promise<WelcomeSettings> => ({ ...this.kept });
  private changed: (next: WelcomeSettings) => void = () => {};
  watchSettings = (changed: (next: WelcomeSettings) => void): void => void (this.changed = changed);
  /** Another window saves settings. */
  change(next: Partial<WelcomeSettings>): void {
    this.kept = { ...this.kept, ...next };
    this.changed({ ...this.kept });
  }
  openShortcut = async (): Promise<string> => "⌥Space";
  close = (openBar: boolean): void => void this.closedWith.push(openBar);
}

/** A clock the test moves by hand. */
class FakeTimer {
  private tasks: { at: number; every: number | null; fn: () => void; live: boolean }[] = [];
  now = 0;
  every = (ms: number, fn: () => void): (() => void) => {
    const task = { at: this.now + ms, every: ms, fn, live: true };
    this.tasks.push(task);
    return () => void (task.live = false);
  };
  after = (ms: number, fn: () => void): void => void this.tasks.push({ at: this.now + ms, every: null, fn, live: true });
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      const due = this.tasks.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.now = due.at;
      if (due.every === null) due.live = false;
      else due.at += due.every;
      due.fn();
      await flush();
    }
    this.now = end;
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

let root: HTMLElement;
let api: FakeApi;
let timer: FakeTimer;

beforeEach(() => {
  document.body.innerHTML = "";
  root = document.createElement("div");
  document.body.append(root);
  api = new FakeApi();
  timer = new FakeTimer();
});

const start = async (): Promise<void> => {
  await createWelcomeView(root, api, timer);
  await flush();
};
const title = (): string => root.querySelector("h1")?.textContent ?? "";
const button = (label: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (found === undefined) throw new Error(`no button ${label} in: ${root.textContent}`);
  return found;
};
const click = async (label: string): Promise<void> => {
  button(label).click();
  await flush();
};

describe("welcome", () => {
  it("asks for Accessibility first, then Screen Recording, and names each step", async () => {
    await start();
    expect(title()).toBe("Let Dastyor use your apps");
    expect(root.textContent).toContain("Step 1 of 3 · Accessibility");
    await click("Not now");
    expect(title()).toBe("Let Dastyor see your screen");
    expect(root.textContent).toContain("Step 2 of 3 · Screen Recording");
    await click("Not now");
    expect(title()).toBe("Almost set");
    expect(root.textContent).toContain("Step 3 of 3 · Almost set");
  });

  it("names the helper to turn on, since that is what System Settings lists", async () => {
    await start();
    expect(root.textContent).toContain("Dastyor Helper");
  });

  it("opens System Settings with the guide", async () => {
    await start();
    await click("Open System Settings");
    expect(api.guides).toBe(1);
  });

  it("moves on by itself once the permission is turned on", async () => {
    await start();
    expect(root.textContent).toContain("Waiting for Accessibility");
    api.granted.accessibility = true;
    await timer.advance(1000);
    expect(root.textContent).toContain("Done");
    await timer.advance(600);
    expect(title()).toBe("Let Dastyor see your screen");
  });

  it("offers a reset when the permission still does not arrive", async () => {
    await start();
    expect(root.textContent).not.toContain("Reset and ask again");
    await timer.advance(STALE_MS);
    expect(root.textContent).toContain("another copy of Dastyor Helper");
    button("Reset and ask again");
  });

  it("does not offer a reset once the permission arrives", async () => {
    await start();
    api.granted.accessibility = true;
    await timer.advance(1000);
    await timer.advance(STALE_MS);
    expect(title()).toBe("Let Dastyor see your screen");
    expect(root.textContent).not.toContain("Reset and ask again");
  });

  it("resets the permission of its own page and opens System Settings again", async () => {
    await start();
    await timer.advance(STALE_MS);
    await click("Reset and ask again");
    expect(api.resets).toEqual(["accessibility"]);
    expect(api.guides).toBe(1);
    expect(root.textContent).toContain("Drag Dastyor Helper from the guide into the list, then turn it on");
    expect(root.textContent).toContain("Waiting for Accessibility");
  });

  it("does not offer a reset on a page whose permission arrived as the wait ran out", async () => {
    await start();
    await timer.advance(STALE_MS - 1000);
    api.granted.accessibility = true;
    await timer.advance(1000);
    expect(root.textContent).toContain("Done");
    expect(root.textContent).not.toContain("Reset and ask again");
  });

  it("resets Screen Recording on its page", async () => {
    api.granted = { accessibility: true, screen: false };
    await start();
    await timer.advance(STALE_MS);
    await click("Reset and ask again");
    expect(api.resets).toEqual(["screen"]);
  });

  it("disables the reset button while the reset runs", async () => {
    let finish: () => void = () => {};
    api.resetPermission = () => new Promise<void>((resolve) => (finish = resolve));
    await start();
    await timer.advance(STALE_MS);
    await click("Reset and ask again");
    expect(button("Reset and ask again").disabled).toBe(true);
    finish();
    await flush();
    expect(button("Reset and ask again").disabled).toBe(false);
  });

  it("says why when the reset fails", async () => {
    api.failReset = true;
    await start();
    await timer.advance(STALE_MS);
    await click("Reset and ask again");
    expect(root.querySelector("[role=alert]")?.textContent).toContain("Failed to reset Accessibility");
    expect(api.guides).toBe(0);
  });

  it("still moves on after a reset once the permission is turned on", async () => {
    await start();
    await timer.advance(STALE_MS);
    await click("Reset and ask again");
    api.granted.accessibility = true;
    await timer.advance(1000);
    await timer.advance(600);
    expect(title()).toBe("Let Dastyor see your screen");
  });

  it("stops checking once it has left the permission pages", async () => {
    let checks = 0;
    const permissions = api.permissions;
    api.permissions = async () => (checks++, permissions());
    await start();
    await click("Not now");
    await click("Not now");
    expect(title()).toBe("Almost set");
    const before = checks;
    await timer.advance(5000);
    expect(checks).toBe(before);
  });

  it("skips what is already in place", async () => {
    api.granted = { accessibility: true, screen: false };
    await start();
    expect(title()).toBe("Let Dastyor see your screen");
    expect(root.textContent).toContain("Step 1 of 2");
  });

  it("shows only how to start when nothing is missing, and opens the bar on Start", async () => {
    api.granted = { ...ALL };
    await start();
    expect(title()).toBe("You're set");
    expect(root.textContent).toContain("Step 1 of 1 · Ready");
    expect(root.querySelector("[data-part=tips]")?.textContent).toContain("Press ⌥Space to open the bar.");
    await click("Start");
    expect(api.closedWith).toEqual([true]);
  });

  it("says which permissions are still missing when their steps were skipped", async () => {
    api.granted = { accessibility: true, screen: false };
    await start();
    await click("Not now");
    expect(title()).toBe("Almost set");
    expect(root.textContent).toContain("Claude can't work on this Mac until Dastyor has Screen Recording.");
    api.granted = { ...NONE };
    await start();
    await click("Not now");
    await click("Not now");
    expect(root.textContent).toContain("until Dastyor has Accessibility and Screen Recording.");
    await click("Start");
    expect(api.closedWith).toEqual([true]);
  });

  it("goes from the last page to the first permission that is missing", async () => {
    await start();
    await click("Not now");
    await click("Not now");
    await click("Finish permissions");
    expect(title()).toBe("Let Dastyor use your apps");
    api.granted.accessibility = true;
    await timer.advance(1600);
    await click("Not now");
    await click("Finish permissions");
    expect(title()).toBe("Let Dastyor see your screen");
  });

  it("goes back to a skipped step, and not to one that is done", async () => {
    await start();
    api.granted.accessibility = true;
    await timer.advance(1600);
    expect(title()).toBe("Let Dastyor see your screen");
    expect([...root.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Back");
    await click("Not now");
    expect(title()).toBe("Almost set");
    await click("Back");
    expect(title()).toBe("Let Dastyor see your screen");
  });

  it("keeps polling Screen Recording and hides Back when Accessibility is granted while on Screen Recording", async () => {
    await start();
    await click("Not now");
    expect(title()).toBe("Let Dastyor see your screen");
    const backBtn = button("Back");
    api.granted.accessibility = true;
    await timer.advance(1100);
    // Back is now ineligible and hidden/disabled; even if triggered, polling must keep running.
    expect(backBtn.hidden || backBtn.disabled).toBe(true);
    backBtn.click();
    await flush();
    api.granted.screen = true;
    await timer.advance(3000);
    expect(title()).toBe("You're set");
  });

  it("opens each page at its top, also after the one before was scrolled down", async () => {
    await start();
    document.documentElement.scrollTop = 139;
    await click("Not now");
    expect(title()).toBe("Let Dastyor see your screen");
    expect(document.documentElement.scrollTop).toBe(0);
  });

  it("says what is wrong when the helper does not answer, and closes without opening the bar", async () => {
    api.failCheck = true;
    await start();
    expect(title()).toBe("Finish setting up");
    expect(root.textContent).toContain("Couldn't check permissions: the helper ended.");
    await click("Close");
    expect(api.closedWith).toEqual([false]);
  });
});

describe("the safety tips on the last page", () => {
  const tips = (): string => root.querySelector("[data-part=tips]")?.textContent ?? "";
  beforeEach(() => void (api.granted = { ...ALL }));

  it("say how to pause and stop, and that the questions are best effort", async () => {
    await start();
    expect(tips()).toContain("In Act mode, moving your mouse or typing pauses the task");
    expect(tips()).toContain("in Background mode, only during steps that use them");
    expect(tips()).toContain("Press Esc twice to stop it.");
    expect(tips()).toContain("asked before risky steps such as sending, deleting or paying. This is best effort");
  });

  it("follow the settings, also while the page is open", async () => {
    api.kept = { ...api.kept, pauseOnInput: false, confirmRisky: false };
    await start();
    expect(tips()).toContain("Press Esc twice to stop a task. Pause on mouse or keyboard is off");
    expect(tips()).not.toContain("moving your mouse or typing pauses");
    expect(tips()).toContain("Questions before risky steps are off");
    expect(tips()).not.toContain("You are asked");
    api.change({ confirmAll: true });
    expect(tips()).toContain("You are asked before every click or keystroke.");
    api.change({ confirmAll: false, confirmRisky: true, pauseOnInput: true });
    expect(tips()).toContain("best effort");
    expect(tips()).toContain("moving your mouse or typing pauses");
  });
});

describe("the language of the window", () => {
  it("is Uzbek unless English was picked", async () => {
    api.kept.uiLanguage = "uz";
    await start();
    expect([root.lang, title()]).toEqual(["uz", "Dastyor'ga ilovalaringizda ishlashga ruxsat bering"]);
    expect(root.textContent).toContain("1/3-qadam · Accessibility");
    expect(root.textContent).toContain("Dastyor Helper'ni yoqing");
    await click("Hozir emas");
    await click("Hozir emas");
    expect(title()).toBe("Deyarli tayyor");
    expect(root.textContent).toContain("Accessibility va Screen Recording ruxsati berilmaguncha");
    button("Ruxsat berish");
  });

  it("changes on the page that is open, which goes on waiting for its permission", async () => {
    api.granted = { accessibility: true, screen: false };
    await start();
    api.change({ uiLanguage: "uz" });
    expect([root.lang, title()]).toEqual(["uz", "Dastyor'ga ekranni ko'rishga ruxsat bering"]);
    api.granted.screen = true;
    await timer.advance(1600);
    expect(title()).toBe("Hammasi tayyor");
  });

  it("is Uzbek on the page for a helper that does not answer", async () => {
    api.kept.uiLanguage = "uz";
    api.failCheck = true;
    await start();
    expect([root.lang, title()]).toEqual(["uz", "Sozlashni tugating"]);
    await click("Yopish");
    expect(api.closedWith).toEqual([false]);
  });
});
