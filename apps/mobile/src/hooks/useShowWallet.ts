import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/services/api";

type WalletState = { wallet?: { balance_paise?: number }; balance_paise?: number; customer_wallet_enabled?: boolean };

/** Wallet shows (as a tab, or in More while Food is live) only while the customer wallet is on, or while the customer still has money in it. Same
 * query as the Wallet screen, so turning the wallet on in admin brings it back on the next refresh. */
export function useShowWallet(): boolean {
  const q = useQuery({ queryKey: ["wallet"], queryFn: () => apiClient.getWallet() as Promise<WalletState> });
  if (!q.data) return false;
  const balance = Number(q.data.wallet?.balance_paise ?? q.data.balance_paise ?? 0);
  return q.data.customer_wallet_enabled !== false || balance > 0;
}
