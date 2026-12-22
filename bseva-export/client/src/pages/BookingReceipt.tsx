import { useEffect, useState } from "react";
import { useLocation, useParams, useSearch } from "wouter";
import Layout from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { api, downloadBookingReceiptPdf, downloadInvoicePdf, openBookingReceiptHtml, rupees } from "@/lib/api";
import { formatDisplayDate, formatDisplaySlot, formatDisplayTime, minutesBetweenTimes } from "@/lib/formatDate";
import { useAuth } from "@/_core/hooks/useAuth";
import { getLoginUrl } from "@/const";
import { Calendar, Clock, MapPin, Printer, ArrowLeft, Loader2, Download, Share2 } from "lucide-react";
import { toast } from "sonner";
import PreparationChecklist from "@/components/PreparationChecklist";
import PujariLiveTrackCard from "@/components/PujariLiveTrackCard";
import BookingContactSupport from "@/components/BookingContactSupport";
import ReportButton from "@/components/reports/ReportDialog";
import RescheduleCard from "@/components/RescheduleCard";
import { hasBookingStarted, translatedTokenLabel } from "@bseva/config";
import { useI18n } from "@/i18n/I18nProvider";
import PrintableBSevaHeader from "@/components/PrintableBSevaHeader";
import { shareSafely } from "@/lib/browserActions";
import { downloadSamagriListForBooking } from "@/lib/downloadSamagriList";
import { formatPujaDuration, formatPujaTitleText } from "@bseva/locales";
import { PujaTitle } from "@/components/PujaTitle";
import { bookingListReturnPath } from "@/lib/bookingListReturn";

function statusColor(status: string) {
  switch (status) {
    case "confirmed":
    case "accepted":
      return "bg-green-100 text-green-800";
    case "pending":
    case "pending_acceptance":
      return "bg-yellow-100 text-yellow-800";
    case "in_progress":
      return "bg-blue-100 text-blue-700 ring-1 ring-blue-300 dark:bg-blue-500/20 dark:text-blue-300 dark:ring-blue-400/40 status-live";
    case "completed":
      return "bg-gray-100 text-gray-800";
    case "cancelled":
      return "bg-red-100 text-red-800";
    case "date_passed":
      return "bg-amber-100 text-amber-800";
    default:
      return "bg-gray-100 text-gray-800";
  }
}

export default function BookingReceipt() {
  const { t, lang } = useI18n();
  const params = useParams<{ id: string }>();
  const search = useSearch();
  const qs = new URLSearchParams(search);
  const idOrNumber = params.id || qs.get("number") || "";
  const { user, loading: authLoading } = useAuth();
  const [, setLocation] = useLocation();
  const [booking, setBooking] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [samagriDownloading, setSamagriDownloading] = useState(false);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setLocation(
        getLoginUrl({
          role: "customer",
          returnPath: idOrNumber ? `/booking/${idOrNumber}` : "/my-bookings",
        })
      );
      return;
    }
    if (!idOrNumber) {
      setLoading(false);
      return;
    }
    setLoading(true);
    api<any>(`/bookings/${encodeURIComponent(idOrNumber)}`)
      .then((row) => {
        setBooking(row);
      })
      .catch((e) => {
        toast.error(e.message || t("web.booking.loadFailed"));
        setBooking(null);
      })
      .finally(() => setLoading(false));
  }, [user, authLoading, idOrNumber, setLocation]);

  if (authLoading || loading) {
    return (
      <Layout>
        <div className="min-h-[50vh] flex items-center justify-center">
          <Loader2 className="w-10 h-10 animate-spin text-primary" />
        </div>
      </Layout>
    );
  }

  if (!booking) {
    return (
      <Layout>
        <div className="container py-16 text-center space-y-4">
          <h1 className="text-h1">{t("web.booking.notFound")}</h1>
          <Button onClick={() => setLocation(bookingListReturnPath())}>{t("nav.bookings")}</Button>
        </div>
      </Layout>
    );
  }

  const showPujari = booking.pujari_details_visible === true && !!booking.pujari_name;
  const displayStatus = String(booking.customer_display_status || booking.status || "pending");
  const displayStatusLabel =
    displayStatus === "confirmed" ? t("web.booking.confirmed") : t(`status.${displayStatus}`);
  const slot = formatDisplaySlot(booking.booking_date, booking.start_time);
  // The booking's own start and end (fixed when it was booked), not the service's current duration, which may
  // have changed since; that only fills in when the booking has no end time.
  const durationMinutes =
    minutesBetweenTimes(booking.start_time, booking.end_time) ?? (Number(booking.duration_minutes) || 0);
  const paymentStatusKey = `status.${booking.payment_status}`;
  const paymentStatusLabel = booking.payment_status
    ? translatedTokenLabel(t(paymentStatusKey), paymentStatusKey, String(booking.payment_status))
    : "—";
  const cancelFeePaise = Number(booking.cancel_fee_paise || 0);
  const refundPaise = Number(booking.refund_paise || 0);
  // Its day is over without the puja being started: the team follows it up (no cancel or reschedule here).
  const datePassed = displayStatus === "date_passed";
  // A cancelled or finished puja has no pujari still to be shared, so the "shared before your puja" hint goes.
  const bookingClosed = ["cancelled", "completed"].includes(String(booking.status || "")) || datePassed;
  // The server refuses a customer's cancel or reschedule once the puja's start time has passed.
  const canCancel =
    user?.role === "customer" &&
    !datePassed &&
    !hasBookingStarted(booking.booking_date, booking.start_time) &&
    ["pending", "pending_acceptance", "confirmed"].includes(String(booking.status || ""));

  async function cancelBooking() {
    const reason = window.prompt(t("web.booking.cancelReason"));
    if (reason === null) return;
    if (reason.trim().length < 5) {
      toast.error(t("web.booking.cancelReason"));
      return;
    }
    try {
      await api(
        `/bookings/${booking.id}/cancel?reason=${encodeURIComponent(reason.trim())}`,
        { method: "POST" }
      );
      toast.success(t("web.booking.cancelled"));
      const refreshed = await api<any>(`/bookings/${booking.id}`);
      setBooking(refreshed);
    } catch (e: any) {
      toast.error(e.message || t("web.booking.cancelFailed"));
    }
  }

  async function shareReceipt() {
    const data = {
      title: t("web.booking.receipt"),
      text: `${formatPujaTitleText(booking.service_name) || booking.service_name} · ${booking.booking_number}`,
      url: window.location.href,
    };
    try {
      const result = await shareSafely(data);
      if (result === "copied") toast.success(t("web.booking.linkCopied"));
    } catch (error) {
      if ((error as DOMException)?.name !== "AbortError") toast.error(t("web.booking.shareFailed"));
    }
  }

  async function openReceiptDocument() {
    try {
      await openBookingReceiptHtml(String(booking.id));
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t("web.booking.loadFailed"));
    }
  }

  async function downloadReceipt() {
    try {
      await downloadBookingReceiptPdf(String(booking.id));
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : t("web.booking.loadFailed"));
    }
  }

  async function downloadSamagri() {
    setSamagriDownloading(true);
    try {
      await downloadSamagriListForBooking(String(booking.id), booking.booking_number);
      toast.success(t("web.booking.samagriDownloaded"));
    } catch {
      toast.error(t("web.booking.samagriDownloadFailed"));
    } finally {
      setSamagriDownloading(false);
    }
  }

  return (
    <Layout>
      <div className="container max-w-3xl py-10 print:py-0 print:max-w-none">
        <PrintableBSevaHeader documentTitle={t("web.booking.receipt")} reference={booking.booking_number} />
        {booking.status === "awaiting_payment" && (
          <Card className="mb-6 border-amber-300 bg-amber-50 print:hidden dark:bg-amber-950/30">
            <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm font-medium">{t("pay.awaiting")}</p>
              <Button size="sm" onClick={() => setLocation(`/payment/return?booking_id=${encodeURIComponent(String(booking.id))}`)}>
                {t("pay.complete")}
              </Button>
            </CardContent>
          </Card>
        )}
        <div className="flex flex-wrap gap-2 mb-6 print:hidden">
          <Button variant="outline" size="sm" onClick={() => setLocation(bookingListReturnPath())}>
            <ArrowLeft className="w-4 h-4 mr-1" /> {t("nav.bookings")}
          </Button>
          <Button size="sm" onClick={() => void openReceiptDocument()}>
            <Printer className="w-4 h-4 mr-1" /> {t("web.booking.printReceipt")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void downloadReceipt()}>
            <Download className="w-4 h-4 mr-1" /> {t("common.download")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void shareReceipt()}>
            <Share2 className="w-4 h-4 mr-1" /> {t("common.share")}
          </Button>
          {canCancel && (
            <Button size="sm" variant="destructive" onClick={() => void cancelBooking()}>
              {t("booking.cancel")}
            </Button>
          )}
          {user?.role === "customer" ? (
            <ReportButton bookingId={String(booking.id)} viewer="customer" counterpartId={booking.pujari_id} />
          ) : null}
        </div>

        {user?.role === "customer" && datePassed ? (
          <Card className="mb-4 border-amber-300 bg-amber-50 print:hidden dark:bg-amber-950/30">
            <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm font-medium">{t("booking.datePassedNote")}</p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setLocation(`/customer/support/new?booking=${encodeURIComponent(String(booking.id))}`)}
              >
                {t("chat.newChat")}
              </Button>
            </CardContent>
          </Card>
        ) : null}

        {user?.role === "customer" ? <BookingContactSupport bookingNumber={String(booking.booking_number || booking.id)} /> : null}

        {user?.role === "customer" && !datePassed && (canCancel || Number(booking.reschedule_count || 0) > 0) ? (
          <RescheduleCard
            bookingId={String(booking.id)}
            customerTimezone={booking.customer_timezone}
            virtual={booking.mode === "virtual"}
            durationMinutes={booking.duration_minutes}
            onChanged={() => api<any>(`/bookings/${encodeURIComponent(String(booking.id))}`).then(setBooking)}
          />
        ) : null}

        <Card className="border-2 border-primary/30 shadow-md print:shadow-none print:border">
          <CardHeader className="border-b bg-secondary/20 print:bg-transparent">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">{t("web.booking.receipt")}</p>
                <CardTitle className="text-2xl mt-1">
                  <PujaTitle name={booking.service_name || t("web.common.puja")} />
                </CardTitle>
              </div>
              <Badge className={`${statusColor(displayStatus)} print:hidden`}>
                {displayStatusLabel}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-6 space-y-6 text-sm">
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <p className="text-muted-foreground">{t("booking.id")}</p>
                <p className="font-mono font-semibold text-base">{booking.booking_number}</p>
              </div>
              <div>
                <p className="text-muted-foreground">{t("web.booking.internalRef")}</p>
                <p className="font-mono text-xs break-all">{booking.id}</p>
              </div>
              <div>
                <p className="text-muted-foreground">{t("booking.service")}</p>
                <p className="font-medium">
                  <PujaTitle name={booking.service_name} />
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">{t("booking.package")}</p>
                <p className="font-medium">
                  {booking.package_type
                    ? translatedTokenLabel(t(`booking.${booking.package_type}`), `booking.${booking.package_type}`, booking.package_type)
                    : "—"}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground flex items-center gap-1">
                  <Calendar size="0.875rem" /> {t("web.booking.date")}
                </p>
                <p className="font-medium">{formatDisplayDate(booking.booking_date)}</p>
              </div>
              <div>
                <p className="text-muted-foreground flex items-center gap-1">
                  <Clock size="0.875rem" /> {t("web.booking.time")}
                </p>
                <p className="font-medium">{formatDisplayTime(booking.start_time)}</p>
              </div>
              {durationMinutes ? (
                <div>
                  <p className="text-muted-foreground">{t("web.booking.pujaDuration")}</p>
                  <p className="font-medium">{formatPujaDuration(lang, durationMinutes)}</p>
                </div>
              ) : null}
              <div className="sm:col-span-2">
                <p className="text-muted-foreground">{t("web.booking.slot")}</p>
                <p className="font-semibold text-base">{slot}</p>
                {booking.end_time && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t("web.booking.endsApprox", { time: formatDisplayTime(booking.end_time) })}
                  </p>
                )}
              </div>
              <div>
                <p className="text-muted-foreground">{t("booking.mode")}</p>
                <p className="font-medium">{booking.mode ? t(`booking.${booking.mode}`) : "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground flex items-center gap-1">
                  <MapPin size="0.875rem" /> {t("service.location")}
                </p>
                <p className="font-medium">{booking.location_label || booking.address ||"—"}</p>
              </div>
            </div>

            <div className="rounded-lg border p-4 space-y-2 print:hidden">
              <h3 className="font-semibold">{t("booking.payment")}</h3>
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("common.status")}</span>
                <span className="font-medium">{paymentStatusLabel}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("web.booking.base")}</span>
                <span>{rupees(booking.base_price_paise)}</span>
              </div>
              {Number(booking.samagri_charge_paise || 0) > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("web.booking.samagriReimbursed")}</span>
                  <span>{rupees(booking.samagri_charge_paise)}</span>
                </div>
              )}
              {Number(booking.alankaram_charge_paise || 0) > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("web.booking.alankaramReimbursed")}</span>
                  <span>{rupees(booking.alankaram_charge_paise)}</span>
                </div>
              )}
              {Number(booking.food_charge_paise || 0) > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("booking.food")}</span>
                  <span>{rupees(booking.food_charge_paise)}</span>
                </div>
              )}
              {Number(booking.peak_fee_paise || 0) > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("booking.peakFee")}</span>
                  <span>{rupees(booking.peak_fee_paise)}</span>
                </div>
              )}
              {Number(booking.customer_platform_fee_paise || 0) > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("web.booking.platformFee")}</span>
                  <span>{rupees(booking.customer_platform_fee_paise)}</span>
                </div>
              )}
              {Number(booking.gateway_fee_paise || 0) > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{booking.gateway_name || "Payment Gateway"} Transaction Fee</span>
                  <span>{rupees(booking.gateway_fee_paise)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("booking.gst")} ({booking.gst_percent ?? 18}%)</span>
                <span>{rupees(booking.gst_amount_paise)}</span>
              </div>
              <div className="flex justify-between font-semibold border-t pt-2">
                <span>{t("common.total")}</span>
                <span>{rupees(booking.total_paise)}</span>
              </div>
              {cancelFeePaise > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("web.booking.cancellationFee")}</span>
                  <span>{rupees(cancelFeePaise)}</span>
                </div>
              )}
              {refundPaise > 0 && (
                <div className="flex justify-between font-semibold">
                  <span>{t("web.booking.refundAmount")}</span>
                  <span>{rupees(refundPaise)}</span>
                </div>
              )}
            </div>

            {booking.special_instructions ? (
              <div className="rounded-lg border p-4 space-y-2">
                <h3 className="font-semibold">{t("booking.special")}</h3>
                <p>{booking.special_instructions}</p>
              </div>
            ) : null}

            {showPujari || !bookingClosed ? (
              <div className="rounded-lg border p-4 space-y-2">
                <h3 className="font-semibold">{t("booking.pujari")}</h3>
                {showPujari ? (
                  <div className="space-y-1">
                    <p className="font-medium">{booking.pujari_name}</p>
                    {booking.pujari_phone && <p className="text-muted-foreground">{booking.pujari_phone}</p>}
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    {booking.pujari_reveal_note ||
                      t("web.booking.pujariReveal")}
                  </p>
                )}
              </div>
            ) : null}

            {user?.role === "customer" &&
              !datePassed &&
              booking.mode !== "virtual" &&
              Boolean(booking.pujari_id) &&
              ["confirmed", "in_progress"].includes(String(booking.status || "")) && (
                <div className="print:hidden">
                  <PujariLiveTrackCard
                    bookingId={String(booking.id)}
                    destinationLat={booking.latitude}
                    destinationLng={booking.longitude}
                  />
                </div>
              )}

            {booking.preparation ? (
              <div className="space-y-3">
                <PreparationChecklist preparation={booking.preparation} interactive={false} />
                {booking.preparation.verified ? (
                  <Button
                    variant="outline"
                    className="print:hidden"
                    disabled={samagriDownloading}
                    onClick={() => void downloadSamagri()}
                  >
                    {samagriDownloading ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Download className="w-4 h-4 mr-1" />}
                    {t("web.booking.downloadSamagri")}
                  </Button>
                ) : null}
              </div>
            ) : Array.isArray(booking.samagri) && booking.samagri.length > 0 ? (
              <div className="rounded-lg border p-4 space-y-2">
                <h3 className="font-semibold">{t("web.preparation.recommended")}</h3>
                <ul className="list-disc pl-5 space-y-1">
                  {booking.samagri.map((it: any, i: number) => (
                    <li key={i}>
                      {it.name}
                      {it.required ? ` (${t("common.required")})` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="print:hidden flex flex-wrap gap-2 pt-2">
              <Button onClick={() => void openReceiptDocument()}>
                <Printer className="w-4 h-4 mr-1" /> {t("common.print")}
              </Button>
              <Button variant="outline" onClick={() => void downloadReceipt()}>
                <Download className="w-4 h-4 mr-1" /> {t("invoice.downloadPdf")}
              </Button>
              <Button variant="outline" onClick={() => setLocation(bookingListReturnPath())}>
                {t("web.booking.backToBookings")}
              </Button>
              {booking.invoice_id && booking.payment_status === "paid" ? (
                <Button
                  variant="outline"
                  onClick={() => void downloadInvoicePdf(String(booking.invoice_id)).catch((e) => toast.error(e.message))}
                >
                  <Download className="w-4 h-4 mr-1" /> {t("invoice.downloadPdf")}
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>
      </div>
    </Layout>
  );
}
