import type { Action } from "../core/shortcuts";
import type { UiLocale } from "../core/uiLocale";
import type { SetupLine } from "./api";

export type Pane = "appearance" | "shortcuts" | "privacy" | "history";

/** What a control is called, and what it does, said under it. */
type Labelled = readonly [label: string, hint: string];

/** Every word of the Settings window. Why the core refused something comes in its own words. */
export interface SettingsWords {
  settings: string;
  language: string;
  panes: Record<Pane, string>;
  notSaved: (reason: string) => string;

  barPosition: Labelled;
  barPlaces: Record<"pill" | "popover", string>;
  whileRunning: Labelled;
  views: Record<"pill" | "panel", string>;
  startAtLogin: Labelled;
  notAvailable: (reason: string) => string;
  loginUnchanged: (on: boolean) => string;
  basedOn: string;

  anywhere: string;
  stopKeys: string;
  inPanel: string;
  panelKeys: string;
  showHints: Labelled;
  actions: Record<Action, string>;
  pressKeys: string;
  reset: string;
  /** An action whose default keys you gave to another action: it has none until you set some. */
  notSet: string;
  usedBy: (keys: string, actions: string[]) => string;
  needsModifier: string;

  confirmRisky: Labelled;
  confirmAll: Labelled;
  pauseOnInput: Labelled;
  privateMode: Labelled;
  sharedApp: Labelled;
  pickApp: string;
  keepHistory: Labelled;
  mcp: Labelled;
  setupCheck: string;
  check: string;
  checking: string;
  setupNames: Readonly<Record<string, string>>;
  setupStatus: Record<SetupLine["status"], string>;
  /** What to do about a line that is not OK. A check without one is told in the core's words. */
  setupFixes: Readonly<Record<string, string>>;

  noTasks: string;
  clearHistory: string;
}

const EN: SettingsWords = {
  settings: "Settings",
  language: "Language",
  panes: { appearance: "Appearance", shortcuts: "Shortcuts", privacy: "Privacy and safety", history: "History" },
  notSaved: (reason) => `Your last change was not saved: ${reason}`,

  barPosition: ["Bar position", "Where the bar opens."],
  barPlaces: { pill: "Top of screen", popover: "Under the menu bar icon" },
  whileRunning: ["While a task runs", "Applies to the next task. The open shortcut switches a running task to all steps."],
  views: { pill: "Current step", panel: "All steps" },
  startAtLogin: ["Start at login", "Opens Dastyor when you sign in. No task starts."],
  notAvailable: (reason) => `Not available: ${reason}`,
  loginUnchanged: (on) => `The system did not change Start at login. It is still ${on ? "on" : "off"}.`,
  basedOn: "Based on openSkydive (ThinkFlowLab) and openJiuwen computer-use, Apache-2.0",

  anywhere: "Anywhere",
  stopKeys: "Stop: Esc Esc (press Esc twice within a second) while a task runs. This one is fixed.",
  inPanel: "In the panel",
  panelKeys: "These work while the panel is open and has the keyboard. Click a shortcut, then press the new keys.",
  showHints: ["Show shortcuts on buttons", "Each button on the bar shows its key."],
  actions: {
    toggle: "Open or close",
    pause: "Pause or resume",
    modeAct: "Act mode",
    modeDry: "Dry run mode",
    modeGuide: "Guide mode",
    modeBackground: "Background mode",
    allow: "Allow a confirmation",
    skip: "Skip a confirmation",
    history: "History",
    settings: "Settings",
  },
  pressKeys: "Press keys…",
  reset: "Reset",
  notSet: "Not set (its key is taken)",
  usedBy: (keys, actions) => `${keys} is used by ${actions.join(" and ")}`,
  needsModifier: "The open shortcut needs Ctrl, ⌥, ⇧ or ⌘ with the key.",

  confirmRisky: ["Ask before sending, deleting or paying", "You are asked before steps that look like these. This is best effort: it goes by how Claude names each step."],
  confirmAll: ["Ask before every click or keystroke", "The sure way: you are asked before each step that changes anything."],
  pauseOnInput: [
    "Pause when I use the mouse or keyboard",
    "Act mode only: if you touch the mouse or keyboard just before Claude clicks or types, it pauses. Resume carries on. " +
      "In Background mode they pause it only during a step that takes over the mouse and keyboard.",
  ],
  privateMode: [
    "Private mode",
    "Claude sees and acts in only the app you pick. Nothing is written to History. Turning this on, or picking another app, ends a task that runs.",
  ],
  sharedApp: ["Shared app", "Running apps are listed. Steps that reach another app or the whole screen are refused."],
  pickApp: "Pick an app…",
  keepHistory: ["Keep history", "What was asked and how it ended. No screenshots."],
  mcp: ["Let Claude use this Mac (MCP)", "Claude can start tasks here only while this is on."],
  setupCheck: "Setup check",
  check: "Check setup",
  checking: "Checking…",
  setupNames: {
    agent_runtime: "Dastyor's helper program",
    accessibility_permission: "Accessibility permission",
    screen_recording_permission: "Screen Recording permission",
    permissions: "macOS permissions",
  },
  setupStatus: { ok: "OK", warn: "Check", missing: "Action needed" },
  setupFixes: {
    agent_runtime: "Reinstall Dastyor.",
    accessibility_permission: "Turn on Dastyor Helper in System Settings → Privacy & Security → Accessibility. Permissions… in the menu bar icon's menu helps with it.",
    screen_recording_permission:
      "Turn on Dastyor Helper in System Settings → Privacy & Security → Screen & System Audio Recording. Permissions… in the menu bar icon's menu helps with it.",
  },

  noTasks: "No tasks yet.",
  clearHistory: "Clear history",
};

const UZ: SettingsWords = {
  settings: "Sozlamalar",
  language: "Til",
  panes: { appearance: "Ko'rinish", shortcuts: "Tezkor klavishlar", privacy: "Maxfiylik va xavfsizlik", history: "Tarix" },
  notSaved: (reason) => `Oxirgi o'zgartirishingiz saqlanmadi: ${reason}`,

  barPosition: ["Panel joyi", "Panel qayerda ochilishi."],
  barPlaces: { pill: "Ekran tepasida", popover: "Menyu qatoridagi belgi ostida" },
  whileRunning: ["Ish bajarilayotganda", "Keyingi ishdan boshlab amal qiladi. Panelni ochadigan tezkor klavish barcha qadamlarni ko'rsatadi."],
  views: { pill: "Hozirgi qadam", panel: "Barcha qadamlar" },
  startAtLogin: ["Kompyuter yonganda ishga tushsin", "Tizimga kirganingizda Dastyor ochiladi. Hech qanday ish boshlanmaydi."],
  notAvailable: (reason) => `Ishlamaydi: ${reason}`,
  loginUnchanged: (on) => `Tizim bu sozlamani o'zgartirmadi. U hali ham ${on ? "yoqilgan" : "o'chirilgan"}.`,
  basedOn: "openSkydive (ThinkFlowLab) va openJiuwen computer-use asosida, Apache-2.0",

  anywhere: "Istalgan ilovada",
  stopKeys: "To'xtatish: ish bajarilayotganda Esc'ni bir soniya ichida ikki marta bosing. Buni o'zgartirib bo'lmaydi.",
  inPanel: "Panelda",
  panelKeys: "Bular panel ochiq va klaviatura unda bo'lganda ishlaydi. Tezkor klavishni bosing, keyin yangisini tering.",
  showHints: ["Klavishlarni tugmalarda ko'rsatish", "Paneldagi har bir tugma o'z klavishini ko'rsatadi."],
  actions: {
    toggle: "Ochish yoki yopish",
    pause: "Pauza yoki davom etish",
    modeAct: "Bajarish rejimi",
    modeDry: "Faqat reja rejimi",
    modeGuide: "Ko'rsatish rejimi",
    modeBackground: "Orqa fonda rejimi",
    allow: "Savolga ruxsat berish",
    skip: "Savolni rad etish",
    history: "Tarix",
    settings: "Sozlamalar",
  },
  pressKeys: "Klavishlarni bosing…",
  reset: "Qaytarish",
  notSet: "Belgilanmagan (klavishi band)",
  usedBy: (keys, actions) => `${keys} band: ${actions.join(" va ")}`,
  needsModifier: "Panelni ochadigan klavish bilan birga Ctrl, ⌥, ⇧ yoki ⌘ bosilishi kerak.",

  confirmRisky: [
    "Yuborish, o'chirish yoki to'lashdan oldin so'rash",
    "Shunga o'xshagan qadamlardan oldin sizdan so'raladi. Bu to'liq kafolat emas: Claude qadamni qanday nomlashiga qaraladi.",
  ],
  confirmAll: ["Har bir bosish va yozishdan oldin so'rash", "Eng ishonchli yo'l: biror narsani o'zgartiradigan har bir qadamdan oldin sizdan so'raladi."],
  pauseOnInput: [
    "Sichqoncha yoki klaviaturani ishlatsam, pauza qilish",
    "Bajarish rejimida: Claude bosishi yoki yozishidan sal oldin sichqoncha yoki klaviaturaga tegsangiz, ish pauza qilinadi. Davom etish tugmasi uni davom ettiradi. " +
      "Orqa fonda rejimida ular faqat sichqoncha va klaviaturani band qiladigan qadamda pauza qiladi.",
  ],
  privateMode: [
    "Maxfiy rejim",
    "Claude faqat siz tanlagan ilovani ko'radi va faqat unda ishlaydi. Tarixga hech narsa yozilmaydi. Buni yoqish yoki boshqa ilovani tanlash bajarilayotgan ishni tugatadi.",
  ],
  sharedApp: ["Ruxsat berilgan ilova", "Hozir ochiq ilovalar ko'rsatiladi. Boshqa ilovaga yoki butun ekranga tegadigan qadamlar rad etiladi."],
  pickApp: "Ilovani tanlang…",
  keepHistory: ["Tarixni saqlash", "Nima so'ralgani va qanday tugagani yoziladi. Ekran rasmlari saqlanmaydi."],
  mcp: ["Claude shu Mac'da ishlay olsin (MCP)", "Faqat bu yoqilganda Claude bu yerda ish boshlay oladi."],
  setupCheck: "Sozlashni tekshirish",
  check: "Tekshirish",
  checking: "Tekshirilmoqda…",
  setupNames: {
    agent_runtime: "Dastyor'ning yordamchi dasturi",
    accessibility_permission: "Accessibility ruxsati",
    screen_recording_permission: "Screen Recording ruxsati",
    permissions: "macOS ruxsatlari",
  },
  setupStatus: { ok: "Joyida", warn: "Tekshiring", missing: "Tuzatish kerak" },
  setupFixes: {
    agent_runtime: "Dastyor'ni qaytadan o'rnating.",
    accessibility_permission: "Tizim sozlamalari → Privacy & Security → Accessibility bo'limida Dastyor Helper'ni yoqing. Menyu qatoridagi belgining Ruxsatlar… bandi bunda yordam beradi.",
    screen_recording_permission:
      "Tizim sozlamalari → Privacy & Security → Screen & System Audio Recording bo'limida Dastyor Helper'ni yoqing. Menyu qatoridagi belgining Ruxsatlar… bandi bunda yordam beradi.",
  },

  noTasks: "Hali ish bo'lmagan.",
  clearHistory: "Tarixni tozalash",
};

export const settingsWords = (locale: UiLocale): SettingsWords => (locale === "en" ? EN : UZ);
