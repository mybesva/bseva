import { describe, expect, it } from "vitest";
import {
  EMPTY_NEWS_TEXT,
  NEWS_LANGS,
  NEWS_LIMITS,
  NEWS_WELCOME_TEXT,
  addReadNews,
  newsAge,
  newsBadge,
  newsFormError,
  newsPosition,
  newsTextFor,
  newsWhatsappUrl,
  parseReadNews,
  pickNewsLang,
  unreadNewsIds,
} from "./news";

describe("B News", () => {
  it("picks the reader's language, then the app's, then English", () => {
    expect(pickNewsLang("hi", "te")).toBe("hi");
    expect(pickNewsLang(null, "te")).toBe("te");
    expect(pickNewsLang("xx", "ta")).toBe("en");
  });

  it("counts unread from the device's own list", () => {
    const index = { ids: [9, 5, 4], total: 3 };
    expect(unreadNewsIds(index, [5, 77])).toEqual([9, 4]);
    expect(unreadNewsIds(undefined, [])).toEqual([]);
    expect(parseReadNews("[1,\"a\",2]")).toEqual([1, 2]);
    expect(parseReadNews("broken")).toEqual([]);
    expect(newsBadge(0)).toBeUndefined();
    expect(newsBadge(100)).toBe("99+");
  });

  it("keeps the read list short", () => {
    let read: number[] = [];
    for (let i = 1; i <= 2100; i++) read = addReadNews(read, i);
    expect(read).toHaveLength(2000);
    expect(read[0]).toBe(101);
    expect(addReadNews(read, 2100)).toBe(read);
  });

  it("gives the place and the age of a story", () => {
    expect(newsPosition({ ids: [9, 5], total: 40 }, 5, 0)).toBe(2);
    expect(newsPosition({ ids: [9, 5], total: 40 }, 1, 30)).toBe(31);
    const now = Date.parse("2026-12-27T12:00:00Z");
    expect(newsAge("2026-12-27T11:59:40Z", now)).toEqual({ key: "news.justNow" });
    expect(newsAge("2026-12-27T11:01:00Z", now)).toEqual({ key: "news.minutesAgo", count: 59 });
    expect(newsAge("2026-12-26T12:01:00Z", now)).toEqual({ key: "news.hoursAgo", count: 23 });
    expect(newsAge("2026-12-21T12:00:00Z", now)).toEqual({ key: "news.daysAgo", count: 6 });
    expect(newsAge("2026-12-20T12:00:00Z", now)).toBeNull();
  });

  it("shares the headline and the story's link", () => {
    const url = newsWhatsappUrl({ id: 7, title: "A & B" }, "https://www.b-seva.com/");
    expect(decodeURIComponent(url)).toBe("https://wa.me/?text=*A & B*\n\nB News: https://www.b-seva.com/news/7");
  });

  it("checks the form and falls back a whole story at a time", () => {
    const te = { ...EMPTY_NEWS_TEXT, title_te: "శీర్షిక", body_te: "వార్త" };
    expect(newsTextFor(te, "hi")).toEqual({ lang: "te", title: "శీర్షిక", body: "వార్త" });
    expect(newsFormError(te, true)).toBeNull();
    expect(newsFormError({ ...te, title_hi: "ह" }, true)).toContain("Hindi");
    expect(newsFormError({ ...te, title_hi: "ह" }, false)).toBeNull();
    expect(newsFormError(EMPTY_NEWS_TEXT, false)).toBeTruthy();
    expect(newsFormError({ ...te, title_en: "x".repeat(NEWS_LIMITS.title + 1) }, false)).toContain("English");
  });

  it("has a first card that can be published in every language", () => {
    expect(newsFormError(NEWS_WELCOME_TEXT, true)).toBeNull();
    for (const l of NEWS_LANGS) expect(newsTextFor(NEWS_WELCOME_TEXT, l).lang).toBe(l);
  });
});
