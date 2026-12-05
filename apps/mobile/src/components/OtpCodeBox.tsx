import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

const NAVY = "#071A33";
const SAFFRON = "#FF7A00";
const GOLD = "rgba(212,175,55,0.55)";

/**
 * The navy OTP box used for every puja code (customer's start code, pujari's completion code, customer's
 * completion entry): title on top, the digits spread across the full width, a hint below, then any action.
 */
export function OtpCodeBox({
  title,
  icon = "key-outline",
  code,
  hint,
  children,
}: {
  title: string;
  icon?: keyof typeof Ionicons.glyphMap;
  code?: string | null;
  hint?: string | null;
  children?: ReactNode;
}) {
  return (
    <View style={{ borderRadius: 16, backgroundColor: NAVY, padding: 14, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Ionicons name={icon} size={14} color={SAFFRON} />
        <Text style={{ color: SAFFRON, fontSize: 11, fontWeight: "800", letterSpacing: 1.4 }}>{title.toUpperCase()}</Text>
      </View>
      {code ? (
        <View style={{ flexDirection: "row", gap: 8 }} accessibilityLabel={code.split("").join(" ")}>
          {code.split("").map((ch, i) => (
            <View
              key={i}
              style={{
                flex: 1,
                maxWidth: 52,
                height: 50,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: GOLD,
                backgroundColor: "rgba(255,255,255,0.07)",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text style={{ color: "#FFFFFF", fontSize: 24, fontWeight: "800" }}>{ch}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {hint ? <Text style={{ color: "rgba(255,255,255,0.78)", fontSize: 13, lineHeight: 18 }}>{hint}</Text> : null}
      {children}
    </View>
  );
}
