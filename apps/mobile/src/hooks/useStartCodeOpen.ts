import { DEFAULT_START_CODE_MINUTES, isStartCodeOpen, startCodeOpensAt } from "@bseva/config";
import type { Booking } from "@bseva/types";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { apiClient } from "@/services/api";

/** Longest wait between checks, so a long wait or a phone that slept is checked again. */
const MAX_WAIT_MS = 60 * 60 * 1000;

/**
 * Whether the pujari can start this confirmed puja yet: from when the customer gets the start code (the server's
 * minutes before the start). The server refuses to start it before then, so the app offers no Start button until
 * that moment, and re-renders when it comes (or when the app comes back to the front).
 */
export function useStartCodeOpen(booking: Pick<Booking, "booking_date" | "start_time">) {
  const config = useQuery({
    queryKey: ["public-config"],
    queryFn: () => apiClient.publicConfig(),
    staleTime: 5 * 60_000,
  });
  const minutes = Number(config.data?.puja_start_otp_before_minutes) || DEFAULT_START_CODE_MINUTES;
  const opensAt = startCodeOpensAt(booking.booking_date, booking.start_time, minutes);
  const open = isStartCodeOpen(booking.booking_date, booking.start_time, minutes);
  const opensAtMs = opensAt ? opensAt.getTime() : null;
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (open || opensAtMs == null) return;
    const wait = Math.min(Math.max(opensAtMs - Date.now(), 0) + 500, MAX_WAIT_MS);
    const timer = setTimeout(() => setTick((n) => n + 1), wait);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setTick((n) => n + 1);
    });
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, [open, opensAtMs, tick]);

  return { open, opensAt, minutes };
}
