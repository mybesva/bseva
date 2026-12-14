import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { Tabs } from "expo-router";
import { useDarkStatusBarWhileFocused } from "@/hooks/useDarkStatusBarWhileFocused";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

type WalletState = { wallet?: { balance_paise?: number }; balance_paise?: number; customer_wallet_enabled?: boolean };

/** The Wallet tab shows only while the customer wallet is on, or while the customer still has money in it. Same
 * query as the Wallet screen, so turning the wallet on in admin brings the tab back on the next refresh. */
function useShowWalletTab(): boolean {
  const q = useQuery({ queryKey: ["wallet"], queryFn: () => apiClient.getWallet() as Promise<WalletState> });
  if (!q.data) return false;
  const balance = Number(q.data.wallet?.balance_paise ?? q.data.balance_paise ?? 0);
  return q.data.customer_wallet_enabled !== false || balance > 0;
}

export default function CustomerTabs() {
  useDarkStatusBarWhileFocused();
  const { colors } = useAppTheme();
  const { t } = useI18n();
  const showWallet = useShowWalletTab();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textOnDark,
        tabBarStyle: { backgroundColor: colors.tabBar, borderTopColor: colors.gold },
        tabBarLabelStyle: { fontWeight: "600", fontSize: 10 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: t("mobile.home"), tabBarIcon: ({ color, size }) => <Ionicons name="home" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="services"
        options={{ title: t("mobile.services"), tabBarIcon: ({ color, size }) => <Ionicons name="sparkles" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="bookings"
        options={{ title: t("nav.bookings"), tabBarIcon: ({ color, size }) => <Ionicons name="calendar" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="wallet"
        options={{
          title: t("nav.wallet"),
          // href null keeps the screen but removes it from the tab bar.
          href: showWallet ? undefined : null,
          tabBarIcon: ({ color, size }) => <Ionicons name="wallet" color={color} size={size} />,
        }}
      />
      <Tabs.Screen
        name="more"
        options={{ title: t("mobile.more"), tabBarIcon: ({ color, size }) => <Ionicons name="menu" color={color} size={size} /> }}
      />
    </Tabs>
  );
}
