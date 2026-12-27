import { NEWS_NAME } from "@bseva/config";
import { useRoute } from "wouter";
import Layout from "@/components/Layout";
import NewsReader from "@/components/news/NewsReader";
import { useAuth } from "@/_core/hooks/useAuth";
import { useI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/utils";

/** B News, open to everyone. /news/<id> is the link people share: that story first, then the rest. */
export default function News() {
  const { t } = useI18n();
  const { user } = useAuth();
  const [, params] = useRoute("/news/:id");
  const id = params && /^\d{1,15}$/.test(params.id) ? Number(params.id) : null;
  return (
    <Layout>
      {/* The portal shells already add their own spacing. */}
      <section className={cn("w-full", !user && "px-4 py-4")}>
        <h1 className="mx-auto mb-2 w-full max-w-[28rem] text-base font-bold text-foreground lg:max-w-[64rem]">
          {NEWS_NAME} <span className="font-medium text-muted-foreground">· {t("news.tagline")}</span>
        </h1>
        <NewsReader key={id ?? "all"} sharedId={id} />
      </section>
    </Layout>
  );
}
