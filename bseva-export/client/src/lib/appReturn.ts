/**
 * Hand-back to the B-Seva mobile app after the hosted Cashfree checkout (/payment/checkout -> Cashfree ->
 * /payment/return). Each app registers its own URL scheme and names it in the checkout link
 * (#…&app=1&scheme=bsevaqa), so the phone opens the app that started the payment. When every app used "bseva",
 * iOS opened any of them (e.g. B-Seva Pujari QA) and Android asked which one to use.
 *
 * Only the schemes below are ever opened, never a value taken as-is from the link.
 */
export const APP_RETURN_SCHEMES = ["bseva", "bsevapujari", "bsevaqa", "bsevapujariqa"] as const;
export type AppReturnScheme = (typeof APP_RETURN_SCHEMES)[number];

/** App builds from before per-app schemes send no scheme; they all answer to the live customer app's "bseva". */
const LEGACY_APP_SCHEME: AppReturnScheme = "bseva";

/** The scheme to return to: the app's own when it is one of ours, "bseva" when none was sent, otherwise null. */
export function appReturnScheme(value: string | null | undefined): AppReturnScheme | null {
  if (value == null || value === "") return LEGACY_APP_SCHEME;
  return (APP_RETURN_SCHEMES as readonly string[]).includes(value) ? (value as AppReturnScheme) : null;
}

/** <scheme>://payment-return?booking_id=… (new booking) or ?payment_id=… (online charge). */
export function appReturnLink(scheme: AppReturnScheme, ref: { bookingId: string } | { paymentId: string }): string {
  const query =
    "bookingId" in ref
      ? `booking_id=${encodeURIComponent(ref.bookingId)}`
      : `payment_id=${encodeURIComponent(ref.paymentId)}`;
  return `${scheme}://payment-return?${query}`;
}
