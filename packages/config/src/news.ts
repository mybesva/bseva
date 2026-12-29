/** B News: rules shared by the website, the customer/pujari app and the Admin app. */

export const NEWS_NAME = "B News";
export const NEWS_LANGS = ["en", "te", "hi"] as const;
export type NewsLang = (typeof NEWS_LANGS)[number];
export const NEWS_LANG_LABELS: Record<NewsLang, string> = { en: "English", te: "తెలుగు", hi: "हिन्दी" };

/** Same numbers as TITLE_MAX and BODY_MAX in backend/app/news.py. */
export const NEWS_LIMITS = { title: 90, body: 350 } as const;
/** Stories per request (PAGE_SIZE in backend/app/news.py). */
export const NEWS_PAGE_SIZE = 10;

/** Kept on the reader's device only: reading news writes nothing to the server. */
export const NEWS_READ_KEY = "bseva-news-read";
export const NEWS_LANG_KEY = "bseva-news-lang";
/** A card counts as read after it has been on screen this long. */
export const NEWS_READ_AFTER_MS = 1000;
const READ_LIMIT = 2000;

export type NewsStory = {
  id: number;
  lang: NewsLang;
  title: string;
  body: string;
  image_url: string | null;
  published_at: string;
  pinned: boolean;
};
export type NewsPage = { items: NewsStory[]; next_cursor: string | null };
/** Ids in reading order (the newest 1000) and how many stories there are in all. */
export type NewsIndex = { ids: number[]; total: number };

export type NewsText = Record<`${"title" | "body"}_${NewsLang}`, string>;
export type AdminNewsStory = NewsText & {
  id: number;
  status: "draft" | "published";
  pinned: boolean;
  image_url: string | null;
  published_at: string | null;
  updated_at: string;
};
export type AdminNewsPage = {
  items: AdminNewsStory[];
  total: number;
  page: number;
  limit: number;
  pages: number;
  pinned_id: number | null;
};

export function isNewsLang(value: unknown): value is NewsLang {
  return (NEWS_LANGS as readonly unknown[]).includes(value);
}

/** The reader's own choice, else the app's language, else English (Marathi, Kannada, Tamil and Malayalam apps). */
export function pickNewsLang(saved: string | null | undefined, appLang: string): NewsLang {
  if (isNewsLang(saved)) return saved;
  return isNewsLang(appLang) ? appLang : "en";
}

export function parseReadNews(raw: string | null | undefined): number[] {
  try {
    const list: unknown = JSON.parse(raw || "[]");
    return Array.isArray(list) ? list.filter((n): n is number => Number.isSafeInteger(n)) : [];
  } catch {
    return [];
  }
}

/** Adds a story to the read list, dropping the oldest entries so the list never grows without end. */
export function addReadNews(read: readonly number[], id: number): number[] {
  if (read.includes(id)) return read as number[];
  return [...read, id].slice(-READ_LIMIT);
}

export function unreadNewsIds(index: NewsIndex | null | undefined, read: readonly number[]): number[] {
  const seen = new Set(read);
  return (index?.ids ?? []).filter((id) => !seen.has(id));
}

export function newsBadge(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count > 99 ? "99+" : String(count);
}

/** 1-based place of a story, "3 of 95". Falls back to its place in the list for stories older than the index. */
export function newsPosition(index: NewsIndex | null | undefined, id: number, listIndex: number): number {
  const at = index?.ids.indexOf(id) ?? -1;
  return (at >= 0 ? at : listIndex) + 1;
}

/** Translation key for "5 minutes ago", or null once the date itself says more (a week and older). */
export function newsAge(publishedAt: string, now = Date.now()): { key: string; count?: number } | null {
  const minutes = Math.floor((now - Date.parse(publishedAt)) / 60_000);
  if (!Number.isFinite(minutes)) return null;
  if (minutes < 1) return { key: "news.justNow" };
  if (minutes < 60) return { key: "news.minutesAgo", count: minutes };
  if (minutes < 24 * 60) return { key: "news.hoursAgo", count: Math.floor(minutes / 60) };
  const days = Math.floor(minutes / (24 * 60));
  return days < 7 ? { key: "news.daysAgo", count: days } : null;
}

/** What a reader sends: the headline and a link to the story on the website. */
export function newsShareText(story: Pick<NewsStory, "id" | "title">, site: string): string {
  return `${story.title}\n\n${NEWS_NAME}: ${site.replace(/\/$/, "")}/news/${story.id}`;
}

/** The same text in WhatsApp, headline in bold. The app link opens WhatsApp itself; the web link works in any browser. */
export function newsWhatsappUrl(story: Pick<NewsStory, "id" | "title">, site: string, app = false): string {
  return `${app ? "whatsapp://send" : "https://wa.me/"}?text=${encodeURIComponent(newsShareText({ ...story, title: `*${story.title}*` }, site))}`;
}

export const EMPTY_NEWS_TEXT: NewsText = { title_en: "", body_en: "", title_te: "", body_te: "", title_hi: "", body_hi: "" };

/** Starting text for the first card. The admin can change it before publishing. */
export const NEWS_WELCOME_TEXT: NewsText = {
  title_en: "Welcome to B News",
  body_en:
    "Short devotional news about temples, festivals and pujas, in your language. Swipe up for the next story. Whenever you need a puja, book a pujari on B-Seva.",
  title_te: "B News కు స్వాగతం",
  body_te:
    "దేవాలయాలు, పండుగలు, పూజల గురించి భక్తి వార్తలు క్లుప్తంగా, మీ భాషలో. తదుపరి వార్త కోసం పైకి స్వైప్ చేయండి. పూజ అవసరమైనప్పుడు B-Seva లో పూజారిని బుక్ చేసుకోండి.",
  title_hi: "B News में आपका स्वागत है",
  body_hi:
    "मंदिरों, त्योहारों और पूजाओं की भक्ति खबरें संक्षेप में, आपकी भाषा में। अगली खबर के लिए ऊपर स्वाइप करें। जब भी पूजा करानी हो, B-Seva पर पुजारी बुक करें।",
};

export function newsText(story: NewsText): NewsText {
  return Object.fromEntries(Object.keys(EMPTY_NEWS_TEXT).map((k) => [k, story[k as keyof NewsText] || ""])) as NewsText;
}

export function newsLangsWritten(text: NewsText): NewsLang[] {
  return NEWS_LANGS.filter((l) => text[`title_${l}`].trim() && text[`body_${l}`].trim());
}

/** What a reader in `lang` sees; the server uses the same order (English, Telugu, Hindi). */
export function newsTextFor(text: NewsText, lang: NewsLang): { lang: NewsLang; title: string; body: string } {
  const written = newsLangsWritten(text);
  const shown = written.includes(lang) || !written.length ? lang : written[0];
  return { lang: shown, title: text[`title_${shown}`].trim(), body: text[`body_${shown}`].trim() };
}

/** First problem that stops a save or a publish, in plain words, or null. */
export function newsFormError(text: NewsText, publishing: boolean): string | null {
  const names: Record<NewsLang, string> = { en: "English", te: "Telugu", hi: "Hindi" };
  for (const l of NEWS_LANGS) {
    const title = text[`title_${l}`].trim();
    const body = text[`body_${l}`].trim();
    if (title.length > NEWS_LIMITS.title) return `The ${names[l]} headline is longer than ${NEWS_LIMITS.title} letters`;
    if (body.length > NEWS_LIMITS.body) return `The ${names[l]} story is longer than ${NEWS_LIMITS.body} letters`;
    if (publishing && Boolean(title) !== Boolean(body)) {
      return `Add both the headline and the story in ${names[l]}, or leave both empty`;
    }
  }
  if (publishing && !newsLangsWritten(text).length) return "Write the headline and the story in at least one language";
  if (!Object.values(text).some((v) => v.trim())) return "Write a headline or a story first";
  return null;
}
