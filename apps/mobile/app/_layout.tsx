import { Stack } from "expo-router";
import * as Notifications from "expo-notifications";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { AppUpdatePrompt } from "@/components/AppUpdatePrompt";
import { BrandSplash } from "@/components/BrandSplash";
import { AppProviders } from "@/providers/AppProviders";
import { SessionEffects } from "@/providers/SessionEffects";
import { playsSoundInForeground } from "@/services/notificationChannels";
import "@/services/pujariTracking";
import { useAppTheme } from "@/theme/ThemeContext";

Notifications.setNotificationHandler({
  // While the app is open, stay quiet for routine updates but still ring for a new booking request or
  // the pujari's arrival.
  handleNotification: async (notification) => ({
    shouldShowAlert: true,
    shouldPlaySound: playsSoundInForeground(notification.request.content.data),
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

function ThemedStack() {
  const { theme, colors } = useAppTheme();
  return (
    <>
      <StatusBar style={theme === "dark" ? "light" : "light"} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
          animation: "slide_from_right",
        }}
      />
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
