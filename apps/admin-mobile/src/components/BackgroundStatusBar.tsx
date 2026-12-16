import { useFocusEffect } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useCallback, useState } from "react";
import { useAppTheme } from "@/theme/ThemeContext";

/**
 * Status bar for a screen whose top edge is the page background (cream in light mode) instead of the navy
 * header: dark icons in light mode, light icons in dark mode. The app default (root layout) is light icons
 * for the navy headers. Rendered only while its screen is focused: tabs and stacked screens stay mounted,
 * so an always-mounted status bar would keep overriding the screen in front.
 */
export function BackgroundStatusBar() {
  const { theme } = useAppTheme();
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return focused ? <StatusBar style={theme === "dark" ? "light" : "dark"} /> : null;
}
