/** The language of the windows. What the agent and its helper say stays in their own words. */
export type UiLocale = "uz" | "en";

/** Uzbek, unless the person picked English. */
export const resolveUiLocale = (language?: string | null): UiLocale => (language === "en" ? "en" : "uz");

/** How dates and times are written in each language. */
export const DATE_LOCALE: Record<UiLocale, string> = { uz: "uz-Latn-UZ", en: "en-US" };
