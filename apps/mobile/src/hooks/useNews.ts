import {
  NEWS_LANG_KEY,
  NEWS_READ_KEY,
  addReadNews,
  newsAge,
  parseReadNews,
  pickNewsLang,
  unreadNewsIds,
  type NewsLang,
} from "@bseva/config";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { formatDisplayDate } from "@/utils/formatDate";

/** What this phone remembers about B News. The tab badge and the News screen share it; nothing goes to the server. */
type Saved = { read: number[]; lang: string | null };
let saved: Saved | null = null;
let loading = false;
const listeners = new Set<() => void>();

function set(next: Saved) {
  saved = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!saved && !loading) {
    loading = true;
    void Promise.all([AsyncStorage.getItem(NEWS_READ_KEY), AsyncStorage.getItem(NEWS_LANG_KEY)])
      .then(([read, lang]) => set({ read: parseReadNews(read), lang }))
      .catch(() => set({ read: [], lang: null }));
  }
  return () => void listeners.delete(listener);
}

const useSaved = () => useSyncExternalStore(subscribe, () => saved);

export function markNewsRead(id: number) {
  if (!saved) return;
  const read = addReadNews(saved.read, id);
  if (read === saved.read) return;
  set({ ...saved, read });
  void AsyncStorage.setItem(NEWS_READ_KEY, JSON.stringify(read)).catch(() => undefined);
}

/** The reader's own choice, else the app language when news is written in it, else English. */
export function useNewsLang(): { lang: NewsLang; ready: boolean; setLang: (lang: NewsLang) => void } {
  const state = useSaved();
  const { lang: appLang } = useI18n();
  const setLang = useCallback((lang: NewsLang) => {
    set({ read: saved?.read ?? [], lang });
    void AsyncStorage.setItem(NEWS_LANG_KEY, lang).catch(() => undefined);
  }, []);
  return { lang: pickNewsLang(state?.lang, appLang), ready: state !== null, setLang };
}

/** Story ids in reading order, and those not read on this phone. */
export function useNewsUnread(enabled = true) {
  const state = useSaved();
  const index = useQuery({
    queryKey: ["news-index"],
    queryFn: () => apiClient.newsIndex(),
    enabled,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });
  const unread = useMemo(() => (state ? unreadNewsIds(index.data, state.read) : []), [index.data, state]);
  return { index, unread };
}

export function useNewsTime() {
  const { t } = useI18n();
  return (publishedAt: string) => {
    const age = newsAge(publishedAt);
    return age ? t(age.key, { count: age.count }) : formatDisplayDate(publishedAt);
  };
}
