import { describe, expect, it } from "vitest";
import { addressPin, bookingAddressPins, pinsKey } from "./bookingAddress";

describe("bookingAddressPins", () => {
  it("skips an older address saved without a map pin instead of hiding the pinned one", () => {
    // The QA case: "Hyderabad" (oldest, no pin, mirrored to the profile) and "QA test home" (pinned).
    const pins = bookingAddressPins([
      { id: "hyd", latitude: null, longitude: null },
      { id: "home", latitude: 17.4483, longitude: 78.3915 },
    ]);
    expect(pins.map((p) => p.addressId)).toEqual(["home"]);
    expect(pins[0]).toMatchObject({ lat: 17.4483, lng: 78.3915 });
  });

  it("puts the primary (oldest) address first, then the newest", () => {
    const pins = bookingAddressPins([
      { id: "primary", latitude: 17.1, longitude: 78.1 },
      { id: "second", latitude: 17.2, longitude: 78.2 },
      { id: "newest", latitude: "17.3", longitude: "78.3" },
    ]);
    expect(pins.map((p) => p.addressId)).toEqual(["primary", "newest", "second"]);
  });

  it("ignores missing, blank, invalid and 0,0 pins, and repeats of the same spot", () => {
    expect(addressPin({ id: "a", latitude: "", longitude: "" })).toBeNull();
    expect(addressPin({ id: "a", latitude: "abc", longitude: 78 })).toBeNull();
    expect(addressPin({ id: "a", latitude: 0, longitude: 0 })).toBeNull();
    const pins = bookingAddressPins([
      { id: "a", latitude: 17.4483, longitude: 78.3915 },
      { id: "b", latitude: 17.44831, longitude: 78.39151 },
    ]);
    expect(pins).toHaveLength(1);
    expect(bookingAddressPins(null)).toEqual([]);
  });

  it("keys a set of pins so a stored result is reused only while the pins are unchanged", () => {
    const one = bookingAddressPins([{ id: "a", latitude: 17.4483, longitude: 78.3915 }]);
    const two = bookingAddressPins([
      { id: "a", latitude: 17.4483, longitude: 78.3915 },
      { id: "b", latitude: 12.97, longitude: 77.59 },
    ]);
    expect(pinsKey(one)).toBe("17.4483,78.3915");
    expect(pinsKey(two)).not.toBe(pinsKey(one));
  });
});
