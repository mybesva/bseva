import { describe, expect, it } from "vitest";
import { appReturnLink, appReturnScheme } from "./appReturn";

describe("payment hand-back to the mobile app", () => {
  it("returns to the app that started the checkout", () => {
    expect(appReturnScheme("bseva")).toBe("bseva");
    expect(appReturnScheme("bsevapujari")).toBe("bsevapujari");
    expect(appReturnScheme("bsevaqa")).toBe("bsevaqa");
    expect(appReturnScheme("bsevapujariqa")).toBe("bsevapujariqa");
  });

  it("treats app builds that send no scheme as the live customer app", () => {
    expect(appReturnScheme(null)).toBe("bseva");
    expect(appReturnScheme(undefined)).toBe("bseva");
    expect(appReturnScheme("")).toBe("bseva");
  });

  it("never opens a scheme that is not one of ours", () => {
    for (const value of ["javascript", "https", "bsevaadmin", "BSEVAQA", "bsevaqa://x", "bseva ", "intent"]) {
      expect(appReturnScheme(value)).toBeNull();
    }
  });

  it("builds the app link for a booking or an online charge", () => {
    expect(appReturnLink("bsevaqa", { bookingId: "6f1c2b9e-1" })).toBe("bsevaqa://payment-return?booking_id=6f1c2b9e-1");
    expect(appReturnLink("bseva", { paymentId: "a&b=c" })).toBe("bseva://payment-return?payment_id=a%26b%3Dc");
  });
});
