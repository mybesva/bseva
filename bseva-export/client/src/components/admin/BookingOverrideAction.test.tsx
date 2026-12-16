import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BookingOverrideAction } from "./BookingOverrideAction";

const render = (b: { status: string; pujari_id?: string | null }) =>
  renderToStaticMarkup(<BookingOverrideAction booking={{ id: "b1", booking_number: "BSV-1", ...b }} onDone={() => undefined} />);

describe("BookingOverrideAction", () => {
  it("offers Start for a confirmed booking with a pujari", () => {
    const html = render({ status: "confirmed", pujari_id: "p1" });
    expect(html).toContain("Start Puja (Override)");
    expect(html).not.toContain("Complete Puja");
  });

  it("offers Complete for a booking in progress", () => {
    const html = render({ status: "in_progress", pujari_id: "p1" });
    expect(html).toContain("Complete Puja (Override)");
    expect(html).not.toContain("Start Puja");
  });

  it("offers nothing for other statuses or without a pujari", () => {
    for (const status of ["pending", "pending_acceptance", "awaiting_payment", "completed", "cancelled", "rejected"]) {
      expect(render({ status, pujari_id: "p1" })).toBe("");
    }
    expect(render({ status: "confirmed", pujari_id: null })).toBe("");
  });
});
