import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ABOUT_APPROVED_I18N_KEYS } from "./aboutContent";
import { LANGS, dictionaries } from "./index";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const keysIn = (path: string, pattern: RegExp) => [...read(path).matchAll(pattern)].map((m) => m[1]);

/** Every line on the About page of the website and the apps, and the website's footer links. */
const KEYS = [
  ...Object.values(ABOUT_APPROVED_I18N_KEYS),
  ...keysIn("apps/mobile/src/components/AboutScreenContent.tsx", /t\("(about\.\w+)"\)/g),
  ...keysIn("bseva-export/client/src/pages/About.tsx", /"(ab\.\w+)"/g),
  ...keysIn("bseva-export/client/src/components/AboutEssenceCards.tsx", /"(ab\.\w+)"/g),
  "legal.pujariTerms",
  "footer.refundPolicy",
  "footer.appTerms",
  "footer.deleteAccount",
  "footer.rights",
];

const SCRIPT: Record<string, RegExp> = {
  hi: /[\u0900-\u097f]/,
  mr: /[\u0900-\u097f]/,
  te: /[\u0c00-\u0c7f]/,
  ta: /[\u0b80-\u0bff]/,
  kn: /[\u0c80-\u0cff]/,
  ml: /[\u0d00-\u0d7f]/,
};

describe("About page", () => {
  it.each(LANGS.filter((lang) => lang !== "en"))("is fully translated in %s", (lang) => {
    expect(KEYS.length).toBeGreaterThan(90);
    const english = KEYS.filter((key) => dictionaries.en[key] && !SCRIPT[lang].test(dictionaries[lang][key] ?? ""));
    expect(english).toEqual([]);
  });

  it("shows no text in a language where English shows none", () => {
    const extra = LANGS.flatMap((lang) =>
      KEYS.filter((key) => !dictionaries.en[key] && dictionaries[lang][key]).map((key) => `${lang}:${key}`),
    );
    expect(extra).toEqual([]);
  });

  it("shows no ** marks in the apps", () => {
    const marked = LANGS.flatMap((lang) => KEYS.filter((k) => k.startsWith("about.") && dictionaries[lang][k]?.includes("**")));
    expect(marked).toEqual([]);
  });
});
