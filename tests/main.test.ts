import { beforeEach, expect, it, vi } from "vitest";

const text = (part: string): string => document.querySelector(`[data-part=${part}]`)?.textContent ?? "";

/** The page as a browser loads it at this address, with no desktop core. */
async function loadAt(address: string): Promise<void> {
  vi.resetModules();
  history.replaceState(null, "", address);
  await import("../src/main");
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
});

it("opens on the ready panel, in Uzbek, in a plain browser", async () => {
  await loadAt("/");
  await expect.poll(() => text("ready")).toContain("Dastyor tayyor");
  expect(document.documentElement.dataset).toMatchObject({ view: "bar", shell: "browser" });
  expect(document.querySelector("textarea, input")).toBeNull();
});

it("plays the scripted agent for ?task=, as if Claude had asked for it", async () => {
  await loadAt("/?task=Export%20the%20report");
  await expect.poll(() => text("pill")).toContain("Export the report");
  await expect.poll(() => text("title"), { timeout: 3_000 }).toBe("Reading the window");
});
