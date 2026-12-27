import { describe, expect, it } from "vitest";
import { cartTotals, foodTimeProblem, formatFoodTime, mapNotificationLinkToMobile, rupeesToPaise, type MenuDish } from "./index";

const dish = (id: string, price_paise: number): MenuDish => ({
  id, price_paise, name: id, description: "", ingredients: "", category: "meal", portion: "", photo_url: null,
});

describe("food", () => {
  it("adds up the cart; the delivery charge only once there is food", () => {
    const menu = [dish("a", 50000), dish("b", 1250)];
    expect(cartTotals(menu, { a: 2, b: 3, gone: 4 }, 4000)).toMatchObject({ count: 5, items: 103750, total: 107750 });
    expect(cartTotals(menu, {}, 4000).total).toBe(0);
  });

  it("checks the time in Indian time", () => {
    const kitchen = { notice_hours: 24, opens_at: "06:00", closes_at: "20:00" };
    const now = new Date("2026-12-27T04:30:00Z"); // 10:00 AM in India
    expect(foodTimeProblem(kitchen, "2026-12-28", "", now)).toBe("missing");
    expect(foodTimeProblem(kitchen, "2026-12-28", "09:59", now)).toBe("too_soon");
    expect(foodTimeProblem(kitchen, "2026-12-28", "10:00", now)).toBeNull();
    expect(foodTimeProblem(kitchen, "2026-12-29", "20:01", now)).toBe("closed");
    expect(foodTimeProblem(kitchen, "2027-01-27", "10:00", now)).toBe("too_far");
    expect(formatFoodTime("2026-12-28T20:00:00+00:00")).toBe("29-12-2026, 1:30 AM");
  });

  it("reads typed rupees", () => {
    expect(["50", "50.5", "1,200", "", "abc", "5.999", "-3"].map(rupeesToPaise)).toEqual([5000, 5050, 120000, 0, null, null, null]);
  });

  it("opens food notifications in the app", () => {
    expect(mapNotificationLinkToMobile("/customer/food/orders/x1", "consumer")).toBe("/customer/food/orders/x1");
    expect(mapNotificationLinkToMobile("/customer/food/kitchen", "consumer")).toBe("/customer/food/kitchen");
    expect(mapNotificationLinkToMobile("/admin/food", "admin")).toBe("/food");
  });
});
