import { locationKey } from "@/lib/serviceAvailabilityStorage";

/** A saved address's map pin: what booking and the service-area check use. */
export type AddressPin = { addressId: string | null; lat: number; lng: number; key: string };

type SavedAddressLike = {
  id?: string | number | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
};

export function addressPin(addr: SavedAddressLike): AddressPin | null {
  const { latitude, longitude } = addr;
  if (latitude == null || longitude == null || latitude === "" || longitude === "") return null;
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  return { addressId: addr.id != null ? String(addr.id) : null, lat, lng, key: locationKey(lat, lng) };
}

/**
 * Saved addresses that have a map pin, in the order booking offers them: the primary address first (listed
 * first under My Address; the profile mirrors it), then the newest. `/customer/addresses` lists them oldest
 * first. Addresses without a pin are skipped instead of blocking the others: booking needs the pin.
 */
export function bookingAddressPins(list: SavedAddressLike[] | null | undefined): AddressPin[] {
  const rows = Array.isArray(list) ? list : [];
  const ordered = rows.length > 1 ? [rows[0], ...rows.slice(1).reverse()] : rows;
  const pins: AddressPin[] = [];
  for (const row of ordered) {
    const pin = addressPin(row);
    if (pin && !pins.some((p) => p.key === pin.key)) pins.push(pin);
  }
  return pins;
}

/** Identifies a set of pins, so a stored availability result is reused only while the pins are unchanged. */
export function pinsKey(pins: AddressPin[]): string {
  return pins.map((p) => p.key).join("|");
}
