import type { UiLocale } from "../core/uiLocale";
import type { Step } from "./welcomeView";

/** The words around a key drawn between them. */
type AroundKey = readonly [before: string, after: string];

/** Every word of the first-run window. Why the core could not do something comes in its own words. */
export interface WelcomeWords {
  steps: Record<Step, string>;
  progress: (current: number, total: number, label: string) => string;
  back: string;
  notNow: string;
  start: string;
  close: string;
  errorTitle: string;

  titles: Record<"accessibility" | "screen", string>;
  bodies: Record<"accessibility" | "screen", (helper: string) => string>;
  openSystemSettings: string;
  waitingFor: (permission: string) => string;
  given: string;
  dragHint: string;
  staleHint: (helper: string) => string;
  reset: string;
  wasReset: (helper: string) => string;

  readyTitle: string;
  almostSetTitle: string;
  almostSet: (missing: string[]) => string;
  finishPermissions: string;
  ask: string;
  openTip: AroundKey;
  pauseTipOn: AroundKey;
  pauseTipOff: AroundKey;
  askAllTip: string;
  askRiskyTip: string;
  askOffTip: string;
}

const EN: WelcomeWords = {
  steps: { accessibility: "Accessibility", screen: "Screen Recording", ready: "Ready" },
  progress: (current, total, label) => `Step ${current} of ${total} · ${label}`,
  back: "Back",
  notNow: "Not now",
  start: "Start",
  close: "Close",
  errorTitle: "Finish setting up",

  titles: { accessibility: "Let Dastyor use your apps", screen: "Let Dastyor see your screen" },
  bodies: {
    accessibility: (helper) => `Accessibility lets Claude click and type for you. In the list that opens, turn on ${helper}: it is the program Dastyor works through.`,
    screen: (helper) => `Screen Recording lets Claude see what it is doing. Turn on ${helper} in the list that opens.`,
  },
  openSystemSettings: "Open System Settings",
  waitingFor: (permission) => `Waiting for ${permission}…`,
  given: "✓ Done",
  dragHint: "Not in the list? Drag the app tile from the guide into it.",
  staleHint: (helper) => `Already on? That switch may belong to another copy of ${helper}. Reset it, then turn it on again.`,
  reset: "Reset and ask again",
  wasReset: (helper) => `Reset. Drag ${helper} from the guide into the list, then turn it on.`,

  readyTitle: "You're set",
  almostSetTitle: "Almost set",
  almostSet: (missing) => `Claude can't work on this Mac until Dastyor has ${missing.join(" and ")}. Finish now, or open this window again from the menu bar icon.`,
  finishPermissions: "Finish permissions",
  ask: "Ask Claude to do something on this Mac. Every step shows in Dastyor's bar.",
  openTip: ["Press ", " to open the bar."],
  pauseTipOn: ["In Act mode, moving your mouse or typing pauses the task (in Background mode, only during steps that use them). Press ", " twice to stop it."],
  pauseTipOff: ["Press ", " twice to stop a task. Pause on mouse or keyboard is off in Settings → Privacy and safety."],
  askAllTip: "You are asked before every click or keystroke.",
  askRiskyTip: "You are asked before risky steps such as sending, deleting or paying. This is best effort, so keep an eye on the bar.",
  askOffTip: "Questions before risky steps are off in Settings → Privacy and safety.",
};

const UZ: WelcomeWords = {
  steps: { accessibility: "Accessibility", screen: "Screen Recording", ready: "Tayyor" },
  progress: (current, total, label) => `${current}/${total}-qadam · ${label}`,
  back: "Orqaga",
  notNow: "Hozir emas",
  start: "Boshlash",
  close: "Yopish",
  errorTitle: "Sozlashni tugating",

  titles: { accessibility: "Dastyor'ga ilovalaringizda ishlashga ruxsat bering", screen: "Dastyor'ga ekranni ko'rishga ruxsat bering" },
  bodies: {
    accessibility: (helper) => `Accessibility ruxsati bilan Claude siz uchun bosadi va yozadi. Ochilgan ro'yxatda ${helper}'ni yoqing: Dastyor shu dastur orqali ishlaydi.`,
    screen: (helper) => `Screen Recording ruxsati bilan Claude nima qilayotganini ko'radi. Ochilgan ro'yxatda ${helper}'ni yoqing.`,
  },
  openSystemSettings: "Tizim sozlamalarini ochish",
  waitingFor: (permission) => `${permission} ruxsatini kutyapti…`,
  given: "✓ Ruxsat berildi",
  dragHint: "Ro'yxatda yo'qmi? Yo'riqnomadagi ilova belgisini ro'yxatga sudrab olib boring.",
  staleHint: (helper) => `Allaqachon yoqilganmi? U ${helper}'ning boshqa nusxasiga tegishli bo'lishi mumkin. Uni bekor qiling, keyin qaytadan yoqing.`,
  reset: "Bekor qilib, qayta so'rash",
  wasReset: (helper) => `Bekor qilindi. Yo'riqnomadagi ${helper}'ni ro'yxatga sudrab olib boring, keyin yoqing.`,

  readyTitle: "Hammasi tayyor",
  almostSetTitle: "Deyarli tayyor",
  almostSet: (missing) => `Dastyor'ga ${missing.join(" va ")} ruxsati berilmaguncha Claude shu Mac'da ishlay olmaydi. Hozir tugating yoki bu oynani keyin menyu qatoridagi belgidan oching.`,
  finishPermissions: "Ruxsat berish",
  ask: "Claude'dan shu Mac'da biror ish qilishni so'rang. Har bir qadam Dastyor panelida ko'rinadi.",
  openTip: ["Panelni ochish uchun ", " bosing."],
  pauseTipOn: ["Bajarish rejimida sichqonchani qimirlatsangiz yoki yozsangiz, ish pauza qilinadi (Orqa fonda rejimida faqat ularni ishlatadigan qadamda). To'xtatish uchun ", " ni ikki marta bosing."],
  pauseTipOff: ["Ishni to'xtatish uchun ", " ni ikki marta bosing. Sichqoncha yoki klaviatura bilan pauza qilish Sozlamalar → Maxfiylik va xavfsizlik bo'limida o'chirilgan."],
  askAllTip: "Har bir bosish va yozishdan oldin sizdan so'raladi.",
  askRiskyTip: "Yuborish, o'chirish yoki to'lash kabi xavfli qadamlardan oldin sizdan so'raladi. Bu to'liq kafolat emas, shuning uchun panelni kuzatib turing.",
  askOffTip: "Xavfli qadamlardan oldin so'rash Sozlamalar → Maxfiylik va xavfsizlik bo'limida o'chirilgan.",
};

export const welcomeWords = (locale: UiLocale): WelcomeWords => (locale === "en" ? EN : UZ);
