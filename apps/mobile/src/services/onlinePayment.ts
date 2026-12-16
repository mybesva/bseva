import * as Linking from "expo-linking";
import type { ChargeCheckout, CheckoutSession } from "@bseva/api-client";
import { APP_SCHEME } from "@/config/appVariant";
import { resolveApiBase } from "@/services/api";

/**
 * Website origin that hosts Cashfree's checkout for the app. Defaults to the API origin (QA and Production
 * serve web and API from one domain); set EXPO_PUBLIC_WEB_URL when they differ.
 */
export function webBaseUrl(): string {
  const explicit = (process.env.EXPO_PUBLIC_WEB_URL || "").trim().replace(/\/$/, "");
  if (explicit) return explicit;
  return resolveApiBase().replace(/\/api(\/v1)?$/, "");
}

/**
 * Open Cashfree's secure checkout in the phone's browser (UPI apps, cards, net banking). The session id goes in
 * the URL fragment, which browsers never send to a server. When payment ends the website returns to this app via
 * <APP_SCHEME>://payment-return (`scheme` tells the website which B-Seva app to open); the app then asks the server,
 * which verifies the payment with Cashfree.
 */
export async function openHostedCheckout(bookingId: string, session: CheckoutSession): Promise<void> {
  const fragment = new URLSearchParams({
    booking_id: bookingId,
    sid: session.payment_session_id,
    env: session.environment === "production" ? "production" : "sandbox",
    app: "1",
    scheme: APP_SCHEME,
  }).toString();
  await Linking.openURL(`${webBaseUrl()}/payment/checkout#${fragment}`);
}

/**
 * Same hosted checkout for an online charge (reschedule fee, Muhurtham consultation, Seva registration, a later
 * date of a recurring booking). The website returns to <APP_SCHEME>://payment-return?payment_id=…
 */
export async function openChargeCheckout(checkout: ChargeCheckout): Promise<void> {
  const fragment = new URLSearchParams({
    payment_id: checkout.payment_id,
    sid: checkout.payment_session_id,
    env: checkout.environment === "production" ? "production" : "sandbox",
    app: "1",
    scheme: APP_SCHEME,
  }).toString();
  await Linking.openURL(`${webBaseUrl()}/payment/checkout#${fragment}`);
}

/**
 * App screen for the website's hand-back after checkout: <scheme>://payment-return?booking_id=… (new booking) or
 * ?payment_id=… (online charge). Null for any other link. app/+native-intent.tsx opens this screen directly, so
 * the link is handled once, by the router's own deep-link navigation: it lands on the payment screen that is
 * already open instead of stacking a redirect screen and a second copy of the customer section on top of it.
 */
export function paymentReturnRoute(link: string): string | null {
  const match = /^(?:[a-z][a-z0-9+.-]*:)?\/*payment-return\/?(?:\?([^#]*))?(?:#.*)?$/i.exec(link.trim());
  if (!match) return null;
  const query = new URLSearchParams(match[1] ?? "");
  const paymentId = query.get("payment_id");
  if (paymentId) return `/customer/payment/charge/${encodeURIComponent(paymentId)}`;
  const bookingId = query.get("booking_id");
  return bookingId ? `/customer/payment/${encodeURIComponent(bookingId)}` : "/customer";
}
