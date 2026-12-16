import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/_core/hooks/useAuth";
import { bookingAddressPins, pinsKey, type AddressPin } from "@/lib/bookingAddress";
import type { CustomerAddress } from "@bseva/types";
import {
  clearStoredAvailability,
  isBrowserReload,
  locationKey,
  readStoredAvailability,
  writeStoredAvailability,
} from "@/lib/serviceAvailabilityStorage";

export type ServiceAvailabilityStatus =
  | "idle"
  | "checking"
  | "available"
  | "unavailable"
  | "no_address"
  | "permission_denied"
  | "unsupported"
  | "error";

type ServiceAvailabilityState = {
  status: ServiceAvailabilityStatus;
  serviceAvailable: boolean;
  canBook: boolean;
  checking: boolean;
  lastCheckedAt: number | null;
  /** Saved address the result is for (the one in the service area, when there is one); booking starts with it. */
  addressId: string | null;
  /**
   * Re-check using the saved addresses. `lat`/`lng`: a just-saved address, checked first.
   * `silent`: keep the current status until the answer arrives (no "checking" state, e.g. mid-booking).
   */
  refresh: (opts?: { lat?: number; lng?: number; silent?: boolean }) => Promise<void>;
};

const ServiceAvailabilityContext = createContext<ServiceAvailabilityState | null>(null);

/** The customer's saved addresses that have a map pin, in booking order (see bookingAddressPins). */
async function fetchAddressPins(): Promise<AddressPin[]> {
  return bookingAddressPins(await api<CustomerAddress[]>("/customer/addresses"));
}

function withPreferredPin(pins: AddressPin[], lat: number, lng: number): AddressPin[] {
  const key = locationKey(lat, lng);
  const match = pins.find((p) => p.key === key) ?? { addressId: null, lat, lng, key };
  return [match, ...pins.filter((p) => p.key !== key)];
}

export function ServiceAvailabilityProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const isCustomer = Boolean(isAuthenticated && user?.role === "customer");
  const customerId = isCustomer ? String(user!.id) : null;

  const [status, setStatus] = useState<ServiceAvailabilityStatus>("idle");
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [addressId, setAddressId] = useState<string | null>(null);

  const checkSeqRef = useRef(0);
  const resolvedSessionRef = useRef<string | null>(null);

  const settle = useCallback(
    (userId: string, next: ServiceAvailabilityStatus, key: string, pinAddressId: string | null) => {
      const at = Date.now();
      setStatus(next);
      setAddressId(pinAddressId);
      setLastCheckedAt(at);
      writeStoredAvailability({ userId, status: next, checkedAt: at, locationKey: key, addressId: pinAddressId });
      resolvedSessionRef.current = userId;
    },
    []
  );

  const settleNoAddress = useCallback((userId: string) => {
    setStatus("no_address");
    setAddressId(null);
    setLastCheckedAt(Date.now());
    clearStoredAvailability();
    resolvedSessionRef.current = userId;
  }, []);

  // Booking is open when any pinned saved address is in the service area: check them in booking order and stop
  // at the first one that is, so one out-of-area (or older, unpinned) address does not block the others.
  const checkPins = useCallback(
    async (userId: string, pins: AddressPin[], seq: number, opts?: { silent?: boolean }) => {
      if (!opts?.silent) setStatus("checking");
      const key = pinsKey(pins);
      let failed = false;
      for (const pin of pins) {
        try {
          const result = await api<{ service_available: boolean }>(
            `/service-availability?lat=${encodeURIComponent(String(pin.lat))}&lng=${encodeURIComponent(String(pin.lng))}`
          );
          if (seq !== checkSeqRef.current) return;
          if (result.service_available) {
            settle(userId, "available", key, pin.addressId);
            return;
          }
        } catch {
          if (seq !== checkSeqRef.current) return;
          failed = true;
        }
      }
      // A failed check is "unknown", not "unavailable": show the error with Try again instead.
      settle(userId, failed ? "error" : "unavailable", key, pins[0]?.addressId ?? null);
    },
    [settle]
  );

  const refresh = useCallback(
    async (opts?: { lat?: number; lng?: number; silent?: boolean }) => {
      if (!customerId) return;
      resolvedSessionRef.current = null;
      const seq = ++checkSeqRef.current;

      let pins: AddressPin[];
      try {
        pins = await fetchAddressPins();
      } catch {
        if (seq === checkSeqRef.current) setStatus("error");
        return;
      }
      if (seq !== checkSeqRef.current) return;
      if (opts?.lat != null && opts?.lng != null) pins = withPreferredPin(pins, opts.lat, opts.lng);

      if (!pins.length) {
        settleNoAddress(customerId);
        return;
      }
      await checkPins(customerId, pins, seq, { silent: opts?.silent });
    },
    [customerId, checkPins, settleNoAddress]
  );

  // Once after login, or on F5 — uses the logged-in customer's saved address pins only (not device GPS).
  useEffect(() => {
    if (authLoading) return;

    if (!isCustomer || !customerId) {
      checkSeqRef.current++;
      setStatus("idle");
      setAddressId(null);
      setLastCheckedAt(null);
      resolvedSessionRef.current = null;
      clearStoredAvailability();
      return;
    }

    if (resolvedSessionRef.current === customerId) return;

    const seq = ++checkSeqRef.current;

    void (async () => {
      let pins: AddressPin[];
      try {
        pins = await fetchAddressPins();
      } catch {
        if (seq === checkSeqRef.current) setStatus("error");
        return;
      }
      if (seq !== checkSeqRef.current) return;

      if (!pins.length) {
        settleNoAddress(customerId);
        return;
      }

      const reload = isBrowserReload();
      const cached = !reload ? readStoredAvailability(customerId) : null;
      if (cached && cached.locationKey === pinsKey(pins)) {
        setStatus(cached.status);
        setAddressId(cached.addressId ?? null);
        setLastCheckedAt(cached.checkedAt);
        resolvedSessionRef.current = customerId;
        return;
      }

      await checkPins(customerId, pins, seq);
    })();
  }, [authLoading, isCustomer, customerId, checkPins, settleNoAddress]);

  const value = useMemo<ServiceAvailabilityState>(() => {
    const checking = status === "checking";
    const canBook = status === "available";
    return {
      status,
      serviceAvailable: canBook,
      canBook,
      checking,
      lastCheckedAt,
      addressId,
      refresh,
    };
  }, [status, lastCheckedAt, addressId, refresh]);

  return (
    <ServiceAvailabilityContext.Provider value={value}>{children}</ServiceAvailabilityContext.Provider>
  );
}

export function useServiceAvailability(): ServiceAvailabilityState {
  const ctx = useContext(ServiceAvailabilityContext);
  if (!ctx) {
    return {
      status: "idle",
      serviceAvailable: false,
      canBook: false,
      checking: false,
      lastCheckedAt: null,
      addressId: null,
      refresh: async () => undefined,
    };
  }
  return ctx;
}
