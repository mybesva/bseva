import { newsBadge } from "@bseva/config";
import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import { TabLabel, tabTitle } from "@/components/TabLabel";
import { useDarkStatusBarWhileFocused } from "@/hooks/useDarkStatusBarWhileFocused";
import { useNewsUnread } from "@/hooks/useNews";
import { useSectionLive } from "@/hooks/useSectionLive";
import { useShowWallet } from "@/hooks/useShowWallet";
import { useI18n } from "@/providers/I18nProvider";
import { useAppTheme } from "@/theme/ThemeContext";

export default function CustomerTabs() {
  useDarkStatusBarWhileFocused();
  const { colors } = useAppTheme();
  const { t } = useI18n();
  const newsLive = useSectionLive("news") === true;
  const foodLive = useSectionLive("food") === true;
  const showWallet = useShowWallet();
  const news = newsBadge(useNewsUnread(newsLive).unread.length);
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textOnDark,
        tabBarStyle: { backgroundColor: colors.tabBar, borderTopColor: colors.gold },
        tabBarLabel: ({ color, children }) => <TabLabel color={color}>{children}</TabLabel>,
        tabBarItemStyle: { paddingHorizontal: 1 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ ...tabTitle(t("mobile.home")), tabBarIcon: ({ color, size }) => <Ionicons name="home" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="services"
        options={{ ...tabTitle(t("mobile.services")), tabBarIcon: ({ color, size }) => <Ionicons name="sparkles" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="bookings"
        options={{ ...tabTitle(t("nav.bookings")), tabBarIcon: ({ color, size }) => <Ionicons name="calendar" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="wallet"
        options={{
          ...tabTitle(t("nav.wallet")),
          // Food takes this place while it is live; Wallet is then opened from More. href null keeps the screen but
          // leaves it out of the tab bar.
          href: showWallet && !foodLive ? undefined : null,
          tabBarIcon: ({ color, size }) => <Ionicons name="wallet" color={color} size={size} />,
        }}
      />
      <Tabs.Screen
        name="food"
        options={{
          ...tabTitle(t("food.tab")),
          href: foodLive ? undefined : null,
          tabBarIcon: ({ color, size }) => <Ionicons name="restaurant" color={color} size={size} />,
        }}
      />
      <Tabs.Screen
        name="news"
        options={{
          ...tabTitle(t("news.tab"), news ? `${news} ${t("news.unread")}` : undefined),
          href: newsLive ? undefined : null,
          tabBarBadge: news,
          tabBarBadgeStyle: { backgroundColor: "#C2410C", color: "#FFFFFF", fontSize: 10, fontWeight: "700" },
          tabBarIcon: ({ color, size }) => <Ionicons name="newspaper" color={color} size={size} />,
        }}
      />
      <Tabs.Screen
        name="more"
        options={{ ...tabTitle(t("mobile.more")), tabBarIcon: ({ color, size }) => <Ionicons name="menu" color={color} size={size} /> }}
      />
    </Tabs>
  );
}
