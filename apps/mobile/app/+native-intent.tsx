import { paymentReturnRoute } from "@/services/onlinePayment";
import { inAppRouteForLink } from "@/utils/webLinks";

/**
 * Website links that open the app (App Links / Universal Links, e.g. "View booking" in WhatsApp) arrive as
 * full https://b-seva.com/... URLs. Map them to the matching app screen: /my-bookings -> customer bookings,
 * /booking/<id> -> customer booking, /pujari/bookings/<id> -> pujari booking. A signed-out user is sent to
 * sign in by the screen's RoleGate.
 *
 * The website's hand-back after a Cashfree checkout (<scheme>://payment-return?booking_id=… or ?payment_id=…)
 * goes straight to the payment screen: the router handles the link once and reuses the payment screen that is
 * already open. A redirect screen in between pushed itself and then a second customer section on top of it, which
 * left Android users stuck on the payment screen. Anything else (other scheme links, unknown paths) is left to the
 * router.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    if (/^https?:\/\//i.test(path)) return inAppRouteForLink(path) ?? "/";
    return paymentReturnRoute(path) ?? path;
  } catch {
    return "/";
  }
}
