import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { apiClient } from "@/services/api";

/** What this phone remembers about the Food tab: ordering or running a kitchen, and the last delivery address. */
type Saved = { mode: "order" | "kitchen" | null; addressId: string | null };
const KEY = "bseva_food";
let saved: Saved | null = null;
let loading = false;
const listeners = new Set<() => void>();

function publish(next: Saved) {
  saved = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!saved && !loading) {
    loading = true;
    void AsyncStorage.getItem(KEY)
      .then((raw) => publish({ mode: null, addressId: null, ...(raw ? (JSON.parse(raw) as Partial<Saved>) : {}) }))
      .catch(() => publish({ mode: null, addressId: null }));
  }
  return () => void listeners.delete(listener);
}

/** null until the phone has answered. */
export const useFoodSaved = () => useSyncExternalStore(subscribe, () => saved);

export function saveFood(change: Partial<Saved>) {
  publish({ mode: null, addressId: null, ...saved, ...change });
  void AsyncStorage.setItem(KEY, JSON.stringify(saved)).catch(() => undefined);
}

/** The customer's addresses and the one food goes to: the last one used, else the first. */
export function useFoodAddress() {
  const chosen = useFoodSaved()?.addressId;
  const query = useQuery({ queryKey: ["customer-addresses"], queryFn: () => apiClient.listCustomerAddresses() });
  const addresses = query.data ?? [];
  const address = addresses.find((a) => a.id === chosen) ?? addresses[0] ?? null;
  return { addresses, address, ready: query.isFetched };
}

export function useMyKitchen(enabled = true) {
  return useQuery({ queryKey: ["my-kitchen"], queryFn: () => apiClient.myKitchen(), enabled });
}
