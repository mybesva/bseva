import { NEWS_NAME } from "@bseva/config";
import { Clock } from "lucide-react";
import type { ReactNode } from "react";
import BSevaLogo from "@/components/BSevaLogo";
import { WhatsAppIcon } from "@/components/MarketingLayout";
import { useI18n } from "@/i18n/I18nProvider";
import { mediaSrc } from "@/lib/api";
import { cn } from "@/lib/utils";

export type NewsCardStory = { lang: string; title: string; body: string; image_url?: string | null };

/** One story: photo on top (on the left on a wide screen), headline, short text, then time, place and share. */
export default function NewsCard({
  story,
  time,
  position,
  shareUrl,
  wide = true,
  eager,
  children,
}: {
  story: NewsCardStory;
  time: string;
  position?: string;
  /** WhatsApp link; without one the button only shows how it looks (admin preview). */
  shareUrl?: string;
  /** false keeps the phone layout at every width (admin preview). */
  wide?: boolean;
  eager?: boolean;
  /** Extra row under the text, e.g. the language choice on the first card. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const src = mediaSrc(story.image_url);
  // A long story gets a shorter photo and smaller text on a phone, so most of it shows without scrolling.
  const long = story.title.length + story.body.length > 260;
  const shareClass =
    "inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full bg-[#128C4A] px-4 text-sm font-bold text-white transition hover:bg-[#0F7A40] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2";
  const shareBody = (
    <>
      <WhatsAppIcon size="1.125rem" />
      {t("news.share")}
    </>
  );
  return (
    <article className={cn("flex h-full w-full flex-col overflow-hidden bg-card text-card-foreground", wide && "lg:flex-row")}>
      <div className={cn("relative shrink-0 bg-[#FFF8E7]", long ? "h-[27%]" : "h-[42%]", wide && "lg:h-full lg:w-[48%]")}>
        {src ? (
          <img
            src={src}
            alt=""
            loading={eager ? "eager" : "lazy"}
            decoding="async"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center p-8">
            <BSevaLogo variant="full" size="xl" className="h-auto max-h-[70%] w-auto" />
          </div>
        )}
        <span className="absolute bottom-0 left-0 inline-flex items-center gap-1.5 rounded-tr-lg bg-[#1A2B4A]/90 py-1 pl-1.5 pr-3 text-xs font-bold text-white">
          <img src="/bseva-mark.png" alt="" className="h-5 w-5 rounded-sm bg-white object-contain p-px" />
          {NEWS_NAME}
        </span>
      </div>
      <div className={cn("flex min-h-0 flex-1 flex-col px-4 pb-3 pt-3.5", wide && "lg:px-8 lg:pb-6 lg:pt-8")}>
        <div lang={story.lang} className={cn("min-h-0 flex-1 overflow-y-auto", wide && "lg:pr-12")}>
          <h2 className={cn("break-words font-bold leading-snug text-foreground", long ? "text-lg" : "text-xl", wide && "lg:text-[1.75rem]")}>{story.title}</h2>
          <p className={cn("mt-2 break-words text-foreground/85", long ? "text-[0.9375rem] leading-normal" : "text-base leading-relaxed", wide && "lg:mt-4 lg:text-lg lg:leading-relaxed")}>{story.body}</p>
          {children}
        </div>
        <div className="mt-2 flex shrink-0 items-center justify-between gap-3 border-t border-border/50 pt-2.5">
          <div className="min-w-0 text-[0.8125rem] font-medium leading-snug text-muted-foreground">
            <p className="flex items-center gap-1.5">
              <Clock size="0.875rem" className="shrink-0" aria-hidden />
              {time}
            </p>
            {position ? <p>{position}</p> : null}
          </div>
          {shareUrl ? (
            <a href={shareUrl} target="_blank" rel="noopener noreferrer" aria-label={t("news.shareWhatsapp")} className={shareClass}>
              {shareBody}
            </a>
          ) : (
            <span className={shareClass}>{shareBody}</span>
          )}
        </div>
      </div>
    </article>
  );
}
