import {
  HEAD_BOOKING_TABS,
  headBookingLimit,
  headBookingStanding,
  headPujariDistance,
  searchAndSortPujaris,
  type AssignablePujari,
  type HeadBooking,
  type HeadBookingList,
  type HeadBookingTab,
} from "@bseva/config";
import { formatPujaDuration } from "@bseva/locales";
import { Calendar, Clock, MapPin, Search, Video } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { PujaTitle } from "@/components/PujaTitle";
import { PujariPortal } from "@/components/RolePortals";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "@/i18n/I18nProvider";
import { api } from "@/lib/api";
import { formatDisplayDate, formatDisplayTime } from "@/lib/formatDate";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 20;

type Available = {
  current_pujari_id?: string | null;
  declined_pujari_id?: string | null;
  primary_ring_km?: number;
  nearby_pujaris?: AssignablePujari[];
  other_pujaris?: AssignablePujari[];
};

/** Head Pujari: every paid puja at any distance, to take or to give to another pujari. */
export default function HeadBookingsPage() {
  const { t, lang } = useI18n();
  const [tab, setTab] = useState<HeadBookingTab>("needs");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [pages, setPages] = useState(1);
  const [data, setData] = useState<HeadBookingList | null>(null);
  const [taking, setTaking] = useState<HeadBooking | null>(null);
  const [assigning, setAssigning] = useState<HeadBooking | null>(null);
  const request = useRef(0);
  const failed = useCallback((e: unknown) => toast.error(e instanceof Error ? e.message : t("head.pujas.failed")), [t]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(q.trim());
      setPages(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [q]);

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const lists = await Promise.all(
        Array.from({ length: pages }, (_, i) =>
          api<HeadBookingList>(`/head/bookings?tab=${tab}&page=${i + 1}&page_size=${PAGE_SIZE}&q=${encodeURIComponent(search)}`),
        ),
      );
      if (mine === request.current) setData({ ...lists[0], items: lists.flatMap((l) => l.items) });
    } catch (e) {
      if (mine === request.current) {
        setData((old) => old ?? { items: [], total: 0, counts: { needs: 0, mine: 0, others: 0 } });
        failed(e);
      }
    }
  }, [tab, search, pages, failed]);

  useEffect(() => {
    void load();
  }, [load]);

  function openTab(next: HeadBookingTab) {
    if (next === tab) return;
    setData((old) => (old ? { ...old, items: [], total: -1 } : null));
    setPages(1);
    setTab(next);
  }

  const loading = !data || data.total === -1;
  return (
    <PujariPortal>
      <Card className="card-static border-border shadow-sm">
        <CardHeader className="space-y-1">
          <CardTitle className="text-2xl">{t("nav.allPujas")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("head.pujas.desc")}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2" role="tablist">
            {HEAD_BOOKING_TABS.map((id) => (
              <Button key={id} role="tab" aria-selected={tab === id} variant={tab === id ? "default" : "outline"} onClick={() => openTab(id)}>
                {t(`head.pujas.tab.${id}`)}
                {data ? <span className="ml-1.5 tabular-nums opacity-80">{data.counts[id]}</span> : null}
              </Button>
            ))}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("head.pujas.search")} aria-label={t("head.pujas.search")} />
          </div>
          {loading ? (
            <div className="space-y-3">
              <Skeleton className="h-36 w-full" />
              <Skeleton className="h-36 w-full" />
            </div>
          ) : data.items.length === 0 ? (
            <p className="py-10 text-center text-muted-foreground">{t("head.pujas.empty")}</p>
          ) : (
            data.items.map((b) => {
              const limit = headBookingLimit(b, t);
              return (
                <div key={b.id} className="space-y-3 rounded-lg border border-border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <PujaTitle name={b.service_name} as="h3" />
                      <p className="text-xs text-muted-foreground">{b.booking_number}</p>
                    </div>
                    {b.package_type ? <Badge variant="outline" className="capitalize">{b.package_type}</Badge> : null}
                  </div>
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                    <span className="inline-flex items-center gap-1.5"><Calendar className="size-4 text-primary" aria-hidden />{formatDisplayDate(b.booking_date)}</span>
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="size-4 text-primary" aria-hidden />
                      {formatDisplayTime(b.start_time)}
                      {b.duration_minutes ? ` · ${formatPujaDuration(lang, b.duration_minutes)}` : ""}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      {b.mode === "virtual" ? <Video className="size-4 text-primary" aria-hidden /> : <MapPin className="size-4 text-primary" aria-hidden />}
                      {b.mode === "virtual" ? t("mobile.virtual") : b.area || "—"}
                    </span>
                  </div>
                  <p className={cn("text-sm font-medium", b.needs_pujari ? "text-red-700 dark:text-red-400" : "text-foreground")}>
                    {headBookingStanding(b, t)}
                  </p>
                  {limit ? <p className="text-xs text-muted-foreground">{limit}</p> : null}
                  <div className="flex flex-wrap gap-2">
                    {b.can_take ? <Button onClick={() => setTaking(b)}>{t(b.assigned_to_me ? "head.pujas.accept" : "head.pujas.take")}</Button> : null}
                    {b.can_change ? (
                      <Button variant="outline" onClick={() => setAssigning(b)}>
                        {t(b.needs_pujari ? "head.pujas.assign" : "head.pujas.change")}
                      </Button>
                    ) : null}
                    {b.assigned_to_me ? (
                      <Button variant="ghost" asChild>
                        <Link href={`/pujari/bookings/${b.id}`}>{t("head.pujas.view")}</Link>
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
          {!loading && data.items.length < data.total ? (
            <Button variant="outline" className="w-full" onClick={() => setPages((n) => n + 1)}>{t("head.pujas.more")}</Button>
          ) : null}
        </CardContent>
      </Card>
      {taking ? <TakeDialog booking={taking} onClose={() => setTaking(null)} onDone={() => void load()} onError={failed} /> : null}
      {assigning ? <AssignDialog booking={assigning} onClose={() => setAssigning(null)} onDone={() => void load()} onError={failed} /> : null}
    </PujariPortal>
  );
}

type DialogProps = { booking: HeadBooking; onClose: () => void; onDone: () => void; onError: (e: unknown) => void };

function TakeDialog({ booking, onClose, onDone, onError }: DialogProps) {
  const { t } = useI18n();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  async function take() {
    setBusy(true);
    try {
      await api(`/head/bookings/${booking.id}/take`, { method: "POST", body: JSON.stringify({ terms_accepted: true }) });
      toast.success(t("head.pujas.taken"));
      onClose();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
      onDone();
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("head.pujas.takeTitle")}</DialogTitle>
          <DialogDescription>{t("head.pujas.takeBody")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm">
          <PujaTitle name={booking.service_name} />
          <p>{`${formatDisplayDate(booking.booking_date)}, ${formatDisplayTime(booking.start_time)}`}</p>
          <p>{booking.mode === "virtual" ? t("mobile.virtual") : booking.area || "—"}</p>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={agreed} onCheckedChange={(v) => setAgreed(v === true)} className="mt-0.5" />
          <span>{t("head.pujas.takeTerms")}</span>
        </label>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
          <Button disabled={!agreed || busy} onClick={() => void take()}>{t("head.pujas.takeOk")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AssignDialog({ booking, onClose, onDone, onError }: DialogProps) {
  const { t } = useI18n();
  const [data, setData] = useState<Available | null>(null);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<Available>(`/head/bookings/${booking.id}/available-pujaris`)
      .then((d) => live && setData(d))
      .catch((e) => {
        if (!live) return;
        // The puja changed meanwhile (accepted, cancelled…): say why and refresh the list behind.
        onError(e);
        onClose();
        onDone();
      });
    return () => {
      live = false;
    };
    // Loads once for the puja it was opened for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking.id]);

  async function assign(p: AssignablePujari) {
    const name = p.name || "";
    if (p.schedule_conflict && !window.confirm(t("head.pujas.busyAsk", { name }))) return;
    setBusyId(p.id);
    try {
      await api(`/head/bookings/${booking.id}/assign`, {
        method: "POST",
        body: JSON.stringify({ pujari_id: p.id, force_assign: Boolean(p.schedule_conflict) }),
      });
      toast.success(t("head.pujas.sent", { name }));
      onClose();
    } catch (e) {
      onError(e);
    } finally {
      setBusyId(null);
      onDone();
    }
  }

  const ring = data?.primary_ring_km ?? 10;
  const near = data?.nearby_pujaris ?? [];
  const far = data?.other_pujaris ?? [];
  const row = (p: AssignablePujari) => {
    const current = p.id === data?.current_pujari_id;
    return (
      <div key={p.id} className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
        <div className="min-w-0">
          <p className="font-medium">{p.name}</p>
          <p className="text-sm text-muted-foreground">
            {[headPujariDistance(p.distance_km, t), p.city || p.location_label].filter(Boolean).join(" · ")}
          </p>
          {p.id === data?.declined_pujari_id ? <p className="text-xs font-medium text-red-700 dark:text-red-400">{t("head.pujas.declined")}</p> : null}
          {p.schedule_conflict ? <p className="text-xs font-medium text-red-700 dark:text-red-400">{t("head.pujas.busy")}</p> : null}
        </div>
        {current ? (
          <Badge variant="secondary">{t("head.pujas.current")}</Badge>
        ) : (
          <Button size="sm" variant={p.schedule_conflict ? "outline" : "default"} disabled={busyId !== null} onClick={() => void assign(p)}>
            {t(p.schedule_conflict ? "head.pujas.assignAnyway" : "head.pujas.assignOne")}
          </Button>
        )}
      </div>
    );
  };
  const nearShown = searchAndSortPujaris(near, query);
  const farShown = searchAndSortPujaris(far, query);
  return (
    <Dialog open onOpenChange={(open) => !open && busyId === null && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("head.pujas.pickTitle")}</DialogTitle>
          <DialogDescription>
            {`${booking.service_name || ""} · ${formatDisplayDate(booking.booking_date)}, ${formatDisplayTime(booking.start_time)}`}
          </DialogDescription>
        </DialogHeader>
        {!data ? (
          <Skeleton className="h-32 w-full" />
        ) : near.length + far.length === 0 ? (
          <p className="py-6 text-center text-muted-foreground">{t("head.pujas.nobody")}</p>
        ) : (
          <div className="space-y-3">
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("head.pujas.pickSearch")} aria-label={t("head.pujas.pickSearch")} />
            <h4 className="text-sm font-semibold">{t("head.pujas.within", { km: ring })}</h4>
            {nearShown.length ? nearShown.map(row) : <p className="text-sm text-muted-foreground">{t("head.pujas.noneWithin", { km: ring })}</p>}
            {farShown.length ? <h4 className="pt-2 text-sm font-semibold">{t("head.pujas.farther")}</h4> : null}
            {farShown.map(row)}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
