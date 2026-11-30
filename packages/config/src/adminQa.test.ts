import { describe, expect, it } from "vitest";
import {
  adminBookingCanAssign,
  adminBookingDisplayStatus,
  adminBookingNeedsAttention,
  chipSelectionValue,
  filterPujariRoles,
  filterServiceCategories,
  matchesServiceSearch,
  validateAdminCustomerForm,
  validateAdminTempleForm,
  validateGstPercent,
} from "./adminQa";

describe("chipSelectionValue", () => {
  it("includes empty string for All filter", () => {
    expect(chipSelectionValue("").has("")).toBe(true);
  });
});

describe("validateAdminCustomerForm", () => {
  it("flags invalid email and phone", () => {
    const errors = validateAdminCustomerForm({
      name: "A",
      email: "mhddk",
      phone: "12345",
      password: "short",
      location: "",
    });
    expect(errors.email).toBeTruthy();
    expect(errors.phone).toBeTruthy();
    expect(errors.location).toBeTruthy();
  });
});

describe("validateAdminTempleForm", () => {
  it("requires state pincode deity phone", () => {
    const errors = validateAdminTempleForm({
      name: "Temple",
      state: "",
      pincode: "12",
      deity: "",
      contactPhone: "abc",
    });
    expect(errors.state).toBeTruthy();
    expect(errors.pincode).toBeTruthy();
    expect(errors.deity).toBeTruthy();
    expect(errors.contactPhone).toBeTruthy();
  });
});

describe("validateGstPercent", () => {
  it("accepts valid gst", () => {
    expect(validateGstPercent("18")).toBeNull();
    expect(validateGstPercent("101")).toBeTruthy();
  });
});

describe("filterPujariRoles", () => {
  it("filters by level title", () => {
    const rows = [
      { level: 2, title: "Basic Pujas", summary: "", examples: [] },
      { level: 3, title: "Major", summary: "", examples: [] },
    ];
    expect(filterPujariRoles(rows, "Level 2")).toHaveLength(1);
    expect(filterPujariRoles(rows, "Major")).toHaveLength(1);
  });
});

describe("filterServiceCategories", () => {
  it("filters categories by name", () => {
    const rows = [{ name: "Home & Property", slug: "home", description: "" }];
    expect(filterServiceCategories(rows, "Ganapati")).toHaveLength(0);
    expect(filterServiceCategories(rows, "home")).toHaveLength(1);
  });
});

describe("matchesServiceSearch", () => {
  it("matches aliases", () => {
    expect(matchesServiceSearch({ name: "Puja", search_aliases: ["Ganapati"] }, "ganapati")).toBe(true);
  });
});

describe("adminBookingCanAssign", () => {
  it("trusts the server flag when present", () => {
    expect(adminBookingCanAssign({ status: "pending", can_assign: false })).toBe(false);
    expect(adminBookingCanAssign({ status: "confirmed", can_assign: true })).toBe(true);
  });
  it("never offers assignment on closed or unpaid bookings", () => {
    for (const status of ["cancelled", "completed", "in_progress", "awaiting_payment"]) {
      expect(adminBookingCanAssign({ status })).toBe(false);
    }
    expect(adminBookingCanAssign({ status: "rejected", needs_reassignment: false })).toBe(false);
  });
  it("allows live bookings and flagged rejections", () => {
    for (const status of ["pending", "pending_acceptance", "confirmed"]) {
      expect(adminBookingCanAssign({ status })).toBe(true);
    }
    expect(adminBookingCanAssign({ status: "rejected", needs_reassignment: true })).toBe(true);
  });
});

describe("adminBookingNeedsAttention", () => {
  it("does not flag a cancelled booking without a pujari", () => {
    expect(adminBookingNeedsAttention({ status: "cancelled", pujari_id: null })).toBe(false);
    expect(adminBookingNeedsAttention({ status: "awaiting_payment", pujari_id: null })).toBe(false);
  });
  it("flags an assignable booking with no pujari", () => {
    expect(adminBookingNeedsAttention({ status: "pending_acceptance", pujari_id: null })).toBe(true);
    expect(adminBookingNeedsAttention({ status: "confirmed", pujari_id: "p1" })).toBe(false);
  });
});

describe("adminBookingDisplayStatus", () => {
  it("shows Date Passed instead of No Pujari Assigned once the puja day is over", () => {
    expect(adminBookingDisplayStatus({ status: "pending_acceptance", pujari_id: null, has_open_offer: false, date_passed: true })).toBe("date_passed");
    expect(adminBookingDisplayStatus({ status: "pending_acceptance", pujari_id: null, has_open_offer: false })).toBe("no_pujari_assigned");
    expect(adminBookingDisplayStatus({ status: "cancelled", date_passed: false })).toBe("cancelled");
  });
});
