import * as Linking from "expo-linking";
import type { ChargeCheckout, CheckoutSession } from "@bseva/api-client";
import { useEffect } from "react";
import { NativeModules } from "react-native";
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

const closedListeners = new Set<() => void>();

/**
 * Runs `onClosed` when the payment page opened inside the app closes, paid or not. On iPhone the app never leaves the
 * foreground for it, so screens cannot rely on AppState alone to know when to ask the server for the result.
 */
export function useInAppPaymentClosed(onClosed: () => void) {
  useEffect(() => {
    closedListeners.add(onClosed);
    return () => {
      closedListeners.delete(onClosed);
    };
  }, [onClosed]);
}

/**
 * Open Cashfree's payment page inside the app. False when it is switched off for this payment, or this build has no
 * Cashfree kit; the caller then uses the website. The kit's own result is ignored: the server asks Cashfree.
 */
function openInsideApp(session: CheckoutSession): boolean {
  if (!session.in_app || !session.order_id || !NativeModules.CashfreePgApi) return false;
  try {
    // Loaded only when used: importing the kit throws in a build that does not contain it.
    const { CFPaymentGatewayService } =
      require("react-native-cashfree-pg-sdk") as typeof import("react-native-cashfree-pg-sdk");
    const { CFEnvironment, CFSession } = require("cashfree-pg-api-contract") as typeof import("cashfree-pg-api-contract");
    const environment = session.environment === "production" ? CFEnvironment.PRODUCTION : CFEnvironment.SANDBOX;
    const closed = () => closedListeners.forEach((listener) => listener());
    CFPaymentGatewayService.removeCallback();
    CFPaymentGatewayService.setCallback({ onVerify: closed, onError: closed });
    CFPaymentGatewayService.doWebPayment(new CFSession(session.payment_session_id, session.order_id, environment));
    return true;
  } catch {
    return false;
  }
}

/**
 * Open Cashfree's secure checkout (UPI apps, cards, net banking): inside the app when the server says so, else in the
 * phone's browser. There the session id goes in the URL fragment, which browsers never send to a server. When payment ends the website returns to this app via
 * <APP_SCHEME>://payment-return (`scheme` tells the website which B-Seva app to open); the app then asks the server,
 * which verifies the payment with Cashfree.
 */
export async function openHostedCheckout(bookingId: string, session: CheckoutSession): Promise<void> {
  if (openInsideApp(session)) return;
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
  if (openInsideApp(checkout)) return;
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
