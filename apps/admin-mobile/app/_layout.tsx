import { Stack } from "expo-router";
import * as Notifications from "expo-notifications";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { AppUpdatePrompt } from "@/components/AppUpdatePrompt";
import { BrandSplash } from "@/components/BrandSplash";
import { AppProviders } from "@/providers/AppProviders";
import { SessionEffects } from "@/providers/SessionEffects";
import { useAppTheme } from "@/theme/ThemeContext";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

function ThemedStack() {
  const { colors } = useAppTheme();
  return (
    <>
      {/* Light icons for the navy headers (both themes). Screens whose top is the page background
          render <BackgroundStatusBar /> while focused. */}
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }} />
      <AppUpdatePrompt />
    </>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <AppProviders>
        <SessionEffects />
        <BrandSplash>
          <ThemedStack />
        </BrandSplash>
      </AppProviders>
    </GestureHandlerRootView>
  );
}
