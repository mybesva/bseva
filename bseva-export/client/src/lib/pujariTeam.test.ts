import { describe, expect, it } from "vitest";
import { translate, type Lang } from "@bseva/locales";
import { pujarisIncludedShort } from "./pujariTeam";

const tFor = (lang: Lang) => (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);

describe("pujarisIncludedShort", () => {
  it("says pujari or pujaris for the count (was '1 pujari(s) included for this package')", () => {
    const t = tFor("en");
    expect(pujarisIncludedShort(1, t)).toBe("1 pujari included in this package");
    expect(pujarisIncludedShort(2, t)).toBe("2 pujaris included in this package");
    expect(pujarisIncludedShort(0, t)).toBe("1 pujari included in this package");
  });

  it("uses the translated singular and plural", () => {
    expect(pujarisIncludedShort(1, tFor("te"))).toBe("ఈ ప్యాకేజీలో 1 పూజారి ఉన్నారు");
    expect(pujarisIncludedShort(3, tFor("te"))).toBe("ఈ ప్యాకేజీలో 3 పూజారులు ఉన్నారు");
  });
});
