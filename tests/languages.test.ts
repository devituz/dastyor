// Everything the windows say exists in both languages.
import { describe, expect, it } from "vitest";
import { wordsFor } from "../src/core/words";
import { settingsWords } from "../src/settings/settingsWords";
import { welcomeWords } from "../src/welcome/welcomeWords";

/** Each text under its place, such as "buttons.pause.0"; one that is made of others says "made". */
const texts = (value: unknown, place = ""): [place: string, text: string][] => {
  if (typeof value === "string") return [[place, value]];
  if (typeof value === "function") return [[place, "made"]];
  return Object.entries(value as object).flatMap(([key, inner]) => texts(inner, place === "" ? key : `${place}.${key}`));
};
/** The one text that is meant to be empty: the bar is hidden then. */
const EMPTY = ["status.idle"];
/** The helper gives these reasons in English, so only Uzbek has words for them. */
const FROM_HELPER = "pauseReasons.";

describe.each([
  ["the bar", wordsFor],
  ["Settings", settingsWords],
  ["the first-run window", welcomeWords],
])("the words of %s", (_, words) => {
  const [uz, en] = [texts(words("uz")), texts(words("en"))];

  it("are the same ones in Uzbek and in English", () => {
    expect(uz.map(([place]) => place).filter((place) => !place.startsWith(FROM_HELPER)).sort()).toEqual(en.map(([place]) => place).sort());
  });

  it("are never empty", () => {
    expect([...uz, ...en].filter(([place, text]) => text.trim() === "" && !EMPTY.includes(place))).toEqual([]);
  });

  it("are written in Latin letters, in Uzbek with a straight apostrophe", () => {
    expect([...uz, ...en].filter(([, text]) => /[\p{Script=Han}\p{Script=Cyrillic}]/u.test(text))).toEqual([]);
    expect(uz.filter(([, text]) => /[‘’ʻʼ`]/.test(text))).toEqual([]);
  });
});
