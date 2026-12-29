import { describe, expect, it } from "vitest";
import { hasAdminPermission, mapNotificationLinkToMobile, sectionsDraft, toggleSectionAdmin } from "./index";

describe("mapNotificationLinkToMobile", () => {
  it("maps customer booking links", () => {
    expect(mapNotificationLinkToMobile("/booking/abc", "consumer")).toBe("/customer/booking/abc");
    expect(mapNotificationLinkToMobile("/customer/notifications", "consumer")).toBe("/customer/notifications");
    expect(mapNotificationLinkToMobile("/pujari/bookings", "consumer")).toBe("/pujari/jobs");
    expect(mapNotificationLinkToMobile("/pujari/bookings/abc-123", "consumer")).toBe("/pujari/booking/abc-123");
    expect(mapNotificationLinkToMobile("/join/tok", "consumer")).toBe("/join/tok");
  });

  it("opens support chats", () => {
    expect(mapNotificationLinkToMobile("/customer/support/7b0c", "consumer")).toBe("/customer/support/7b0c");
    expect(mapNotificationLinkToMobile("/pujari/support/7b0c", "consumer")).toBe("/pujari/support/7b0c");
    expect(mapNotificationLinkToMobile("https://bseva.in/customer/support/7b0c", "consumer")).toBe("/customer/support/7b0c");
    expect(mapNotificationLinkToMobile("/customer/support", "consumer")).toBe("/customer/support");
    expect(mapNotificationLinkToMobile("/pujari/support?ticket=abc", "consumer")).toBe("/pujari/support/abc");
  });

  it("maps admin links", () => {
    expect(mapNotificationLinkToMobile("/admin/bookings", "admin")).toBe("/(app)/bookings");
    expect(mapNotificationLinkToMobile("/admin/pujaris/xyz", "admin")).toBe("/pujari/xyz");
    expect(mapNotificationLinkToMobile("/admin", "admin")).toBe("/(app)");
  });
});

describe("hasAdminPermission", () => {
  it("lets super_admin through", () => {
    expect(hasAdminPermission("super_admin", [], "manage_admins")).toBe(true);
  });
  it("keeps News and Food from a super_admin without access", () => {
    expect(hasAdminPermission("super_admin", ["manage_admins"], ["view_news", "manage_news"])).toBe(false);
    expect(hasAdminPermission("super_admin", null, "manage_sections")).toBe(false);
    expect(hasAdminPermission("super_admin", ["view_food"], ["view_food", "manage_food"])).toBe(true);
  });
  it("edits who has access without counting the owner", () => {
    const admin = (id: string, is_owner: boolean) => ({ id, name: id, email: id, is_owner, sections: ["news" as const] });
    const draft = sectionsDraft({
      sections: [{ key: "news", label: "News", live: true }, { key: "food", label: "Food", live: false }],
      admins: [admin("me", true), admin("a", false)], authenticator_ready: true, food_commission_set: false,
    });
    expect(draft).toEqual({ news: { live: true, admins: ["a"] }, food: { live: false, admins: [] } });
    expect(toggleSectionAdmin(toggleSectionAdmin(draft, "food", "a"), "news", "a")).toEqual({ news: { live: true, admins: [] }, food: { live: false, admins: ["a"] } });
  });
  it("blocks admin without the permission", () => {
    expect(hasAdminPermission("admin", ["view_customers"], "manage_admins")).toBe(false);
  });
  it("blocks customer accounts", () => {
    expect(hasAdminPermission("customer", ["manage_admins"], "manage_admins")).toBe(false);
  });
});

describe("Head Pujari all pujas link", () => {
  it("opens the same path in the app", () => {
    expect(mapNotificationLinkToMobile("/pujari/head/bookings", "consumer")).toBe("/pujari/head/bookings");
  });
});
