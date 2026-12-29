import {
  NEWS_LANGS,
  NEWS_LANG_LABELS,
  NEWS_READ_AFTER_MS,
  newsBadge,
  newsPosition,
  newsWhatsappUrl,
  unreadNewsIds,
  type NewsLang,
} from "@bseva/config";
import { ChevronDown, ChevronUp, Languages } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import NewsCard from "@/components/news/NewsCard";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "@/i18n/I18nProvider";
import { markNewsRead, useNewsByIds, useNewsFeed, useNewsIndex, useNewsLang, useNewsTime, useReadNews, useSharedStory } from "@/lib/news";
import { cn } from "@/lib/utils";

/** The B News reader: one story at a time, scroll down for older ones. `sharedId` (from a link) is shown first. */
export default function NewsReader({ sharedId }: { sharedId: number | null }) {
  const { t } = useI18n();
  const timeText = useNewsTime();
  const [lang, setLang] = useNewsLang();
  const index = useNewsIndex();
  const read = useReadNews();
  const unread = useMemo(() => unreadNewsIds(index.data, read), [index.data, read]);
  // The unread stories at the moment the view was opened, so cards do not disappear while they are being read.
  const [unreadList, setUnreadList] = useState<number[] | null>(null);
  const showUnread = unreadList !== null;

  const feed = useNewsFeed(lang, !showUnread);
  const picked = useNewsByIds(unreadList ?? [], lang, showUnread);
  const shared = useSharedStory(sharedId, lang);
  const query = showUnread ? picked : feed;

  const stories = useMemo(() => {
    const list = (showUnread ? picked.data : feed.data)?.pages.flatMap((p) => p.items) ?? [];
    if (showUnread || !shared.data) return list;
    return [shared.data, ...list.filter((s) => s.id !== shared.data.id)];
  }, [showUnread, picked.data, feed.data, shared.data]);

  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const activeId = stories[active]?.id;

  // Which card is on screen.
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const seen = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.index));
      },
      { root, threshold: 0.6 },
    );
    root.querySelectorAll("[data-index]").forEach((el) => seen.observe(el));
    return () => seen.disconnect();
  }, [stories]);

  // Read once it has been on screen for a moment, in the tab the person is looking at.
  useEffect(() => {
    if (activeId === undefined) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState === "visible") markNewsRead(activeId);
    }, NEWS_READ_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [activeId]);

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError && active >= stories.length - 3) void fetchNextPage();
  }, [active, stories.length, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  function toTop() {
    setActive(0);
    scroller.current?.scrollTo({ top: 0 });
  }

  function move(step: number) {
    const el = scroller.current;
    if (!el) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: (active + step) * el.clientHeight, behavior: calm ? "auto" : "smooth" });
  }

  function chooseLang(next: NewsLang) {
    setLang(next);
    toTop();
  }

  const waiting = query.isLoading || (sharedId !== null && shared.isLoading) || (showUnread && index.isLoading);
  const pill = "inline-flex min-h-10 items-center gap-1.5 rounded-full px-4 text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

  const langSelect = (id: string) => (
    <select
      id={id}
      value={lang}
      onChange={(e) => chooseLang(e.target.value as NewsLang)}
      aria-label={t("news.language")}
      className="h-10 rounded-full border border-border bg-card px-3 text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      {NEWS_LANGS.map((l) => (
        <option key={l} value={l}>
          {NEWS_LANG_LABELS[l]}
        </option>
      ))}
    </select>
  );

  return (
    <div className="mx-auto w-full max-w-[28rem] lg:max-w-[64rem]">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="inline-flex rounded-full border border-border bg-card p-0.5">
          <button
            type="button"
            aria-pressed={!showUnread}
            onClick={() => {
              setUnreadList(null);
              toTop();
            }}
            className={cn(pill, !showUnread ? "bg-primary text-primary-foreground" : "text-foreground")}
          >
            {t("news.tab")}
          </button>
          <button
            type="button"
            aria-pressed={showUnread}
            onClick={() => {
              setUnreadList(unread);
              toTop();
            }}
            className={cn(pill, showUnread ? "bg-primary text-primary-foreground" : "text-foreground")}
          >
            {t("news.unread")}
            {unread.length ? (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#C2410C] px-1.5 text-xs text-white">
                {newsBadge(unread.length)}
              </span>
            ) : null}
          </button>
        </div>
        {langSelect("news-lang")}
      </div>

      <div className="relative z-[6] h-[calc(100dvh-12.5rem)] lg:h-[calc(100dvh-14rem)] max-h-[44rem] min-h-[29rem] overflow-hidden rounded-2xl border border-border shadow-sm">
        {waiting ? (
          <Skeleton className="h-full w-full rounded-none" />
        ) : !stories.length ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 bg-card p-8 text-center">
            <p className="text-lg font-semibold text-foreground">
              {t(query.isError ? "news.loadFailed" : showUnread ? "news.allRead" : "news.empty")}
            </p>
            {query.isError ? (
              <Button onClick={() => void query.refetch()}>{t("news.retry")}</Button>
            ) : showUnread ? (
              <Button onClick={() => setUnreadList(null)}>{t("news.seeAll")}</Button>
            ) : null}
          </div>
        ) : (
          <div
            ref={scroller}
            tabIndex={0}
            role="feed"
            aria-label={t("news.tab")}
            aria-busy={isFetchingNextPage}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "PageDown") move(1);
              else if (e.key === "ArrowUp" || e.key === "PageUp") move(-1);
              else return;
              e.preventDefault();
            }}
            className="h-full snap-y snap-mandatory overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {stories.map((s, i) => (
              <div key={s.id} data-index={i} className="h-full snap-start snap-always">
                <NewsCard
                  story={s}
                  time={timeText(s.published_at)}
                  position={t("news.position", {
                    index: showUnread ? i + 1 : newsPosition(index.data, s.id, i),
                    total: showUnread ? unreadList.length : Math.max(index.data?.total ?? 0, stories.length),
                  })}
                  shareUrl={newsWhatsappUrl(s, window.location.origin)}
                  eager={i < 2}
                >
                  {s.pinned ? (
                    <label htmlFor="news-lang-card" className="mt-4 inline-flex flex-wrap items-center gap-2 rounded-2xl bg-secondary px-3 py-2 text-sm font-semibold text-secondary-foreground">
                      <Languages size="1.125rem" className="shrink-0 text-primary" aria-hidden />
                      {t("news.language")}
                      {langSelect("news-lang-card")}
                    </label>
                  ) : null}
                </NewsCard>
              </div>
            ))}
            {isFetchNextPageError ? (
              <div className="flex h-24 snap-end items-center justify-center gap-3 bg-card text-sm font-semibold">
                {t("news.loadFailed")}
                <Button size="sm" onClick={() => void fetchNextPage()}>{t("news.retry")}</Button>
              </div>
            ) : null}
          </div>
        )}
        {stories.length > 1 && !waiting ? (
          <div className="absolute right-4 top-4 hidden flex-col gap-2 lg:flex">
            <Button variant="outline" size="icon" className="h-10 w-10 rounded-full bg-card" disabled={active === 0} onClick={() => move(-1)} aria-label={t("news.previous")}>
              <ChevronUp />
            </Button>
            <Button size="icon" className="h-10 w-10 rounded-full" disabled={active >= stories.length - 1} onClick={() => move(1)} aria-label={t("news.next")}>
              <ChevronDown />
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
