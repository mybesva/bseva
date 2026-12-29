import { Text, type ColorValue } from "react-native";

/** Footer tab name: normal size when it fits, a little smaller instead of "My Booki…" when it does not (six tabs, long languages). */
export function TabLabel({ color, children, marginTop = 0 }: { color: ColorValue | string; children: string; marginTop?: number }) {
  return (
    <Text
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.7}
      style={{ color, fontSize: 10, fontWeight: "600", textAlign: "center", alignSelf: "stretch", marginTop }}
    >
      {children}
    </Text>
  );
}

/** Title of a footer tab plus what a screen reader says; without it the icon font's symbol is read out too. */
export function tabTitle(title: string, extra?: string) {
  return { title, tabBarAccessibilityLabel: extra ? `${title}, ${extra}` : title };
}
