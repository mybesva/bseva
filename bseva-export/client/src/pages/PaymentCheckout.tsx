import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import Layout from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/I18nProvider";
import { appReturnScheme } from "@/lib/appReturn";
import { openCashfreeCheckout } from "@/lib/cashfreeCheckout";

export const APP_RETURN_KEY = "bseva.payment.appReturn";
/** Stored under APP_RETURN_KEY for an online charge (the booking flow stores the bare booking id). */
export const APP_RETURN_CHARGE_PREFIX = "charge:";
/** URL scheme of the app that opened the checkout (one of APP_RETURN_SCHEMES), to return to that app. */
export const APP_RETURN_SCHEME_KEY = "bseva.payment.appScheme";

/**
 * Hosted checkout for the mobile app: the app opens /payment/checkout#booking_id=…&sid=…&env=…&app=1&scheme=…
 * (or #payment_id=… for an online charge such as a reschedule fee) in the phone's browser; `scheme` is the app's own
 * URL scheme, so /payment/return hands back to that app. Nothing here confirms anything; the app asks the server
 * for the verified result afterwards.
 */
export default function PaymentCheckout() {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.hash.replace(/^#/, "") : "");
  const bookingId = params.get("booking_id") || "";
  const paymentId = params.get("payment_id") || "";
  const ref = bookingId || paymentId;
  const sid = params.get("sid") || "";
  const env = params.get("env") === "production" ? "production" : "sandbox";

  const start = () => {
    setError(null);
    try {
      // Opened by a mobile app: hand back to it afterwards. A scheme that is not one of ours is never opened.
      const appScheme = params.get("app") === "1" ? appReturnScheme(params.get("scheme")) : null;
      if (appScheme) {
        sessionStorage.setItem(APP_RETURN_KEY, bookingId || `${APP_RETURN_CHARGE_PREFIX}${paymentId}`);
        sessionStorage.setItem(APP_RETURN_SCHEME_KEY, appScheme);
      }
    } catch {
      /* storage blocked: the app still re-checks when it comes back to the foreground */
    }
    openCashfreeCheckout({
      payment_id: paymentId || undefined,
      provider: "cashfree",
      environment: env,
      order_id: "",
      payment_session_id: sid,
      amount_paise: 0,
      currency: "INR",
    }).catch((e: Error) => setError(e.message || t("pay.unavailable")));
  };

  useEffect(() => {
    if (ref && sid) start();
    else setError(t("pay.unavailable"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Layout>
      <div className="mx-auto flex min-h-[50vh] max-w-lg flex-col items-center justify-center gap-4 px-4 text-center">
        {error ? (
          <>
            <p className="text-destructive">{error}</p>
            {ref && sid && <Button onClick={start}>{t("pay.retry")}</Button>}
          </>
        ) : (
          <>
            <Loader2 className="h-10 w-10 animate-spin text-primary" />
            <p>{t("pay.redirecting")}</p>
          </>
        )}
      </div>
    </Layout>
  );
}
