import {
  NEWS_LANG_KEY,
  NEWS_PAGE_SIZE,
  NEWS_READ_KEY,
  addReadNews,
  newsAge,
  parseReadNews,
  pickNewsLang,
  type NewsIndex,
  type NewsLang,
  type NewsPage,
  type NewsStory,
} from "@bseva/config";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useCallback, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { api } from "@/lib/api";
import { formatDisplayDate } from "@/lib/formatDate";

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private window: kept until the page is closed */
  }
}

/** Stories read in this browser. Shared by every tab; nothing is sent to the server. */
let read: number[] | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function getRead(): number[] {
  read ??= parseReadNews(readStorage(NEWS_READ_KEY));
  return read;
}

function onStorage(e: StorageEvent) {
  if (e.key !== NEWS_READ_KEY) return;
  read = null;
  notify();
}

function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}

export function markNewsRead(id: number) {
  const next = addReadNews(getRead(), id);
  if (next === read) return;
  read = next;
  writeStorage(NEWS_READ_KEY, JSON.stringify(next));
  notify();
}

export function useReadNews(): number[] {
  return useSyncExternalStore(subscribe, getRead);
}

/** The language stories are shown in: the reader's choice here, else the website's language, else English. */
export function useNewsLang(): [NewsLang, (lang: NewsLang) => void] {
  const { lang } = useI18n();
  const [saved, setSaved] = useState(() => readStorage(NEWS_LANG_KEY));
  const choose = useCallback((next: NewsLang) => {
    writeStorage(NEWS_LANG_KEY, next);
    setSaved(next);
  }, []);
  return [pickNewsLang(saved, lang), choose];
}

export function useNewsIndex() {
  return useQuery({ queryKey: ["news-index"], queryFn: () => api<NewsIndex>("/news/index"), staleTime: 60_000, retry: 1 });
}

// Pages already read stay as they are while someone reads; opening the page again loads the newest stories.
const FEED = { staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: 1 } as const;

/** Every story, newest first. */
export function useNewsFeed(lang: NewsLang, enabled: boolean) {
  return useInfiniteQuery({
    ...FEED,
    enabled,
    queryKey: ["news", lang],
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      api<NewsPage>(`/news?lang=${lang}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
}

/** The given stories only (the Unread view), a page at a time. */
export function useNewsByIds(ids: number[], lang: NewsLang, enabled: boolean) {
  return useInfiniteQuery({
    ...FEED,
    enabled: enabled && ids.length > 0,
    queryKey: ["news-ids", lang, ids.join(",")],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api<{ items: NewsStory[] }>(`/news/batch?lang=${lang}&ids=${ids.slice(pageParam, pageParam + NEWS_PAGE_SIZE).join(",")}`),
    getNextPageParam: (_last, _pages, start) => (start + NEWS_PAGE_SIZE < ids.length ? start + NEWS_PAGE_SIZE : undefined),
  });
}

/** A story opened from a shared link. */
export function useSharedStory(id: number | null, lang: NewsLang) {
  return useQuery({
    queryKey: ["news-one", id, lang],
    enabled: id !== null,
    queryFn: () => api<NewsStory>(`/news/${id}?lang=${lang}`),
    staleTime: Infinity,
    retry: false,
  });
}

export function useNewsTime() {
  const { t } = useI18n();
  return (publishedAt: string | null) => {
    if (!publishedAt) return t("news.justNow");
    const age = newsAge(publishedAt);
    return age ? t(age.key, { count: age.count }) : formatDisplayDate(publishedAt);
  };
}
