import type { Phase } from "./overlayState";
import type { OverlayMode } from "./protocol";
import type { UiLocale } from "./uiLocale";

/** What a button is called, and what it does, said on hover. */
export type Named = readonly [name: string, does: string];

export type ButtonName = "expand" | "steps" | "pause" | "stop" | "resume" | "dismiss" | "next" | "guideDone" | "skip";
type PermissionName = "accessibility" | "screen";
/** Which way there is more of a question to see; "" when neither. */
export type Way = "up" | "down" | "";

/** Every word of Dastyor's own on the bar. What the agent and its helper say comes in their own words. */
export interface Words {
  status: Record<Phase, string>;
  modeRow: string;
  modes: Record<OverlayMode, { label: string; hint: string; more?: string }>;
  buttons: Record<ButtonName, Named>;
  panel: Record<"history" | "settings" | "collapse", Named>;
  /** The panel while nothing runs. */
  ready: { title: string; how: string; offTitle: string; offHow: string; sees: string; stop: string; pauseInAct: string; pauseInBackground: string };
  demo: string;
  permissionNames: Record<PermissionName, string>;
  missingPermissions: (names: string[]) => string;
  givePermissions: string;
  permissionsHint: string;
  openPrivacy: string;
  privacyHint: string;
  unsaved: (reason: string) => string;
  /** On the button that allows a step, when the question names no verb of its own. */
  allow: string;
  screenText: string;
  target: string;
  pictureAlt: string;
  pictureMissing: string;
  openToReview: string;
  /** For a question with a picture, whose allow button comes once all of it was seen. */
  scrollHint: (allow: string, way: Way) => string;
  /** For one without, whose allow button is there, greyed out. */
  turnOnHint: (allow: string, way: Way) => string;
  showRest: string;
  showAllSteps: (count: number) => string;
  showLess: string;
  sharing: (app: string) => string;
  guideStep: (n: number, total: number) => string;
  handsBusy: string;
  guideFinished: string;
  pickApp: string;
  pickAppDetail: string;
  settingsUnread: string;
  /** The helper's own fixed reasons for a pause, word for word; any other is shown as it comes. */
  pauseReasons: Readonly<Record<string, string>>;
  noTasks: string;
  historyUnread: (reason: string) => string;
  outcomes: Readonly<Record<string, string>>;
  yesterday: string;
  steps: (count: number) => string;
  /** Hours, minutes and seconds; the parts that are left out are null. */
  duration: (hours: number | null, minutes: number | null, seconds: number | null) => string;
}

/** What the helper says when the person's own hands, or Pause, paused the task (authorizer.py, session.py). */
export const HANDS_PAUSED = "Paused: you used the mouse or keyboard";
export const PAUSED = "Paused";
export const WAITS_FOR_HANDS = "Waiting until you stop using the mouse and keyboard";

const units = (parts: [number | null, string][]): string =>
  parts.filter(([count]) => count !== null).map(([count, unit]) => `${count}${unit}`).join(" ");

const EN: Words = {
  status: {
    idle: "", prompt: "Ready", thinking: "Thinking", working: "Working", guiding: "Guide", paused: "Paused",
    confirm: "Waiting for you", undone: "Undone", done: "Done", failed: "Failed", stopped: "Stopped",
  },
  modeRow: "Mode",
  modes: {
    act: { label: "Act", hint: "Claude clicks and types for you, with the app in front." },
    background: {
      label: "Background",
      hint: "Claude clicks and types for you, without bringing the app to the front.",
      more: "Your mouse and keyboard pause it only during a step that takes them over.",
    },
    dry: { label: "Dry run", hint: "Claude plans every step and shows them, but touches nothing." },
    guide: { label: "Guide", hint: "Claude points at where to click, and you do the clicking." },
  },
  buttons: {
    expand: ["Expand", "Shows the steps and the result."],
    steps: ["Show steps", "What was done so far."],
    pause: ["Pause", "Holds the task until you resume it."],
    stop: ["Stop", "Ends the task at once. Its key works in any app."],
    resume: ["Resume", "Goes on from where it paused."],
    dismiss: ["Dismiss", "Closes this. A finished task stays in History."],
    next: ["Next", "You did this one: go on."],
    guideDone: ["Done", "You did this one: go on."],
    skip: ["Skip", "The step is not done."],
  },
  panel: {
    history: ["History", "Your finished tasks. Open one to see how it ended."],
    settings: ["Settings", "Appearance, shortcuts, privacy and safety."],
    collapse: ["Collapse", "Puts the panel away. The same keys open it again."],
  },
  ready: {
    title: "Dastyor is ready",
    offTitle: "Claude is switched off",
    offHow: "Nothing can start here. To let Claude work, open Settings, then Privacy and safety, and turn on Claude's access.",
    how: "Ask Claude to do something on this Mac. Each step shows here, and you can pause or stop it at any time.",
    sees: "Claude sees the windows it works in and the text in them.",
    stop: "Stop: press Esc twice",
    pauseInAct: "Pause: move the mouse or type",
    pauseInBackground: "Your mouse and keyboard pause only a step that uses them",
  },
  demo: "Demo mode (--demo): nothing is clicked or typed. Start Dastyor without --demo to work for real.",
  permissionNames: { accessibility: "Accessibility", screen: "Screen Recording" },
  missingPermissions: (names) => `Missing macOS permission: ${names.join(" and ")}.`,
  givePermissions: "Finish permissions",
  permissionsHint: "Turn on Accessibility and Screen Recording for Dastyor Helper.",
  openPrivacy: "Open Privacy",
  privacyHint: "Pick the app to share in Settings → Privacy and safety.",
  unsaved: (reason) => `Your choice was not saved: ${reason}`,
  allow: "Allow",
  screenText: "Text in the area, as read from your window",
  target: "Claude describes it as",
  pictureAlt: "The area the clicks are limited to",
  pictureMissing: "No picture of the area could be shown, so this cannot be allowed.",
  openToReview: "Open the panel to review",
  scrollHint: (allow, way) => `Scroll${way === "" ? "" : ` ${way}`} to see the whole question; ${allow} appears once you have.`,
  turnOnHint: (allow, way) => `${{ down: "Scroll to the end", up: "Scroll up", "": "See the whole question" }[way]} to turn on ${allow}.`,
  showRest: "Show the rest",
  showAllSteps: (count) => `Show all ${count} steps`,
  showLess: "Show less",
  sharing: (app) => `Sharing: ${app}`,
  guideStep: (n, total) => (total > 0 ? `Guide · ${n} of ${total}` : `Guide · step ${n}`),
  handsBusy: "Clicking in the area: press Esc to stop (moving the mouse also stops it)",
  guideFinished: "Guide finished",
  pickApp: "Pick the app to share",
  pickAppDetail: "Private mode is on. Choose the app in Settings → Privacy and safety.",
  settingsUnread: "Your settings could not be read",
  pauseReasons: {},
  noTasks: "No finished tasks yet.",
  historyUnread: (reason) => `The history could not be read: ${reason}`,
  outcomes: { done: "Done", failed: "Failed", stopped: "Stopped" },
  yesterday: "Yesterday",
  steps: (count) => (count === 1 ? "1 step" : `${count} steps`),
  duration: (hours, minutes, seconds) => units([[hours, "h"], [minutes, "m"], [seconds, "s"]]),
};

const UZ: Words = {
  status: {
    idle: "", prompt: "Tayyor", thinking: "O'ylayapti", working: "Bajaryapti", guiding: "Ko'rsatyapti", paused: "Pauzada",
    confirm: "Javobingizni kutyapti", undone: "Ortga qaytarildi", done: "Bajarildi", failed: "Bajarilmadi", stopped: "To'xtatildi",
  },
  modeRow: "Rejim",
  modes: {
    act: { label: "Bajarish", hint: "Claude ilovani oldinga chiqarib, siz uchun bosadi va yozadi." },
    background: {
      label: "Orqa fonda",
      hint: "Claude ilovani oldinga chiqarmasdan, siz uchun bosadi va yozadi.",
      more: "Sichqoncha va klaviaturangiz faqat ularni band qiladigan qadamda ishni pauza qiladi.",
    },
    dry: { label: "Faqat reja", hint: "Claude har bir qadamni rejalab ko'rsatadi, lekin hech narsaga tegmaydi." },
    guide: { label: "Ko'rsatish", hint: "Claude qayerni bosishni ko'rsatadi, siz o'zingiz bosasiz." },
  },
  buttons: {
    expand: ["Ochish", "Qadamlar va natijani ko'rsatadi."],
    steps: ["Qadamlar", "Shu paytgacha nima qilinganini ko'rsatadi."],
    pause: ["Pauza", "Siz davom ettirguningizcha ishni to'xtatib turadi."],
    stop: ["To'xtatish", "Ishni darhol tugatadi. Klavishi istalgan ilovada ishlaydi."],
    resume: ["Davom etish", "To'xtagan joyidan davom etadi."],
    dismiss: ["Yopish", "Buni yopadi. Tugagan ish tarixda qoladi."],
    next: ["Keyingi", "Buni bajardingiz: davom eting."],
    guideDone: ["Tugatish", "Buni bajardingiz: davom eting."],
    skip: ["Rad etish", "Bu qadam bajarilmaydi."],
  },
  panel: {
    history: ["Tarix", "Tugagan ishlaringiz. Qanday tugaganini ko'rish uchun birini oching."],
    settings: ["Sozlamalar", "Ko'rinish, tezkor klavishlar, maxfiylik va xavfsizlik."],
    collapse: ["Yig'ish", "Panelni yig'adi. Shu klavishlar uni qayta ochadi."],
  },
  ready: {
    title: "Dastyor tayyor",
    offTitle: "Claude ulanishi o'chirilgan",
    offHow: "Hozir bu yerda ish boshlanmaydi. Yoqish uchun: Sozlamalar, keyin Maxfiylik va xavfsizlik, keyin Claude shu Mac'da ishlay olsin.",
    how: "Claude'dan shu Mac'da biror ish qilishni so'rang. Har bir qadam shu yerda ko'rinadi, istalgan payt pauza qilishingiz yoki to'xtatishingiz mumkin.",
    sees: "Claude o'zi ishlayotgan oynalarni va ulardagi matnni ko'radi.",
    stop: "To'xtatish: Esc'ni ikki marta bosing",
    pauseInAct: "Pauza: sichqonchani qimirlating yoki biror klavishni bosing",
    pauseInBackground: "Sichqoncha va klaviatura faqat ularni ishlatadigan qadamni pauza qiladi",
  },
  demo: "Namoyish rejimi (--demo): hech narsa bosilmaydi va yozilmaydi. Haqiqiy ish uchun Dastyor'ni --demo'siz ishga tushiring.",
  permissionNames: { accessibility: "Accessibility", screen: "Screen Recording" },
  missingPermissions: (names) => `macOS ruxsati yetishmayapti: ${names.join(" va ")}.`,
  givePermissions: "Ruxsat berish",
  permissionsHint: "Dastyor Helper uchun Accessibility va Screen Recording ruxsatlarini yoqing.",
  openPrivacy: "Maxfiylikni ochish",
  privacyHint: "Sozlamalar → Maxfiylik va xavfsizlik bo'limida ilovani tanlang.",
  unsaved: (reason) => `Tanlovingiz saqlanmadi: ${reason}`,
  allow: "Ruxsat berish",
  screenText: "Oynangizdan o'qilgan, shu joydagi matn",
  target: "Claude buni shunday ta'riflaydi",
  pictureAlt: "Faqat shu joyda bosiladi",
  pictureMissing: "Joyning rasmini ko'rsatib bo'lmadi, shuning uchun bunga ruxsat berib bo'lmaydi.",
  openToReview: "Ko'rib chiqish uchun panelni oching",
  scrollHint: (allow, way) =>
    `Savolni to'liq ko'rish uchun ${{ down: "pastga ", up: "yuqoriga ", "": "" }[way]}suring; shundan keyin "${allow}" tugmasi chiqadi.`,
  turnOnHint: (allow, way) =>
    `"${allow}" tugmasi yonishi uchun ${{ down: "oxirigacha suring", up: "yuqoriga suring", "": "savolni to'liq ko'ring" }[way]}.`,
  showRest: "Qolganini ko'rsatish",
  showAllSteps: (count) => `${count} ta qadamning hammasini ko'rsatish`,
  showLess: "Kamroq ko'rsatish",
  sharing: (app) => `Faqat: ${app}`,
  guideStep: (n, total) => (total > 0 ? `Ko'rsatish · ${n}/${total}` : `Ko'rsatish · ${n}-qadam`),
  handsBusy: "Shu joyda bosyapti: to'xtatish uchun Esc'ni bosing (sichqonchani qimirlatish ham to'xtatadi)",
  guideFinished: "Ko'rsatish tugadi",
  pickApp: "Qaysi ilovaga ruxsat berishni tanlang",
  pickAppDetail: "Maxfiy rejim yoqilgan. Ilovani Sozlamalar → Maxfiylik va xavfsizlik bo'limida tanlang.",
  settingsUnread: "Sozlamalaringizni o'qib bo'lmadi",
  pauseReasons: {
    [PAUSED]: "Pauzada",
    [HANDS_PAUSED]: "Pauza: sichqoncha yoki klaviaturani ishlatdingiz",
    [WAITS_FOR_HANDS]: "Sichqoncha va klaviaturani bo'shatishingizni kutyapti",
  },
  noTasks: "Hali tugagan ish yo'q.",
  historyUnread: (reason) => `Tarixni o'qib bo'lmadi: ${reason}`,
  outcomes: { done: "Bajarildi", failed: "Bajarilmadi", stopped: "To'xtatildi" },
  yesterday: "Kecha",
  steps: (count) => `${count} qadam`,
  duration: (hours, minutes, seconds) => units([[hours, " soat"], [minutes, " daq"], [seconds, " s"]]),
};

export const wordsFor = (locale: UiLocale): Words => (locale === "en" ? EN : UZ);
