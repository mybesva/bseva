import { NEWS_NAME } from "@bseva/config";
import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, Text, View } from "react-native";
import { BrandLockup } from "@/components/BrandLockup";
import { useAppTheme } from "@/theme/ThemeContext";

// The same file is in the customer/pujari app and the Admin app, so the admin preview is what readers see.

const mark = require("../../../assets/logo-mark.png");

/** Text sizes, largest first. A long story on a small phone steps down until it fits. */
const SIZES = [
  { title: 21, titleLine: 30, body: 17, bodyLine: 27 },
  { title: 19, titleLine: 27, body: 16, bodyLine: 25 },
  { title: 18, titleLine: 25, body: 15, bodyLine: 23 },
  { title: 17, titleLine: 24, body: 14, bodyLine: 21 },
];
const FOOTER = 60;
/** Larger phone text settings are followed up to here; past it the story would not fit on one card. */
const MAX_FONT = 1.2;

export type NewsCardLabels = { time: string; position: string; share: string; shareHint: string };

export function NewsCard({
  title,
  body,
  imageUri,
  height,
  labels,
  onShare,
  language,
}: {
  title: string;
  body: string;
  imageUri: string | null;
  height: number;
  labels: NewsCardLabels;
  onShare?: () => void;
  /** The "News language: Telugu, Change" row on the first card. */
  language?: { label: string; value: string; change: string; onPress: () => void };
}) {
  const { colors } = useAppTheme();
  const [step, setStep] = useState(0);
  const [measured, setMeasured] = useState({ step: 0, height: 0 });
  const [broken, setBroken] = useState(false);

  useEffect(() => setStep(0), [title, body, height]);
  useEffect(() => setBroken(false), [imageUri]);

  const smallestPhoto = Math.round(height * 0.28);
  const room = height - FOOTER - smallestPhoto;
  useEffect(() => {
    if (measured.step === step && measured.height > room && step < SIZES.length - 1) setStep(step + 1);
  }, [measured, room, step]);
  const photo = Math.min(Math.round(height * 0.45), Math.max(smallestPhoto, height - FOOTER - Math.ceil(measured.height)));
  const size = SIZES[step];

  return (
    <View style={{ height, backgroundColor: colors.card, overflow: "hidden" }}>
      <View style={{ height: photo, backgroundColor: "#FFF8E7", alignItems: "center", justifyContent: "center" }}>
        {imageUri && !broken ? (
          <Image
            source={{ uri: imageUri }}
            onError={() => setBroken(true)}
            resizeMode="cover"
            accessible={false}
            style={{ width: "100%", height: "100%" }}
          />
        ) : (
          <BrandLockup height={Math.min(150, Math.round(photo * 0.62))} />
        )}
        <View
          style={{
            position: "absolute",
            left: 0,
            bottom: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            backgroundColor: "#1A2B4AE6",
            borderTopRightRadius: 10,
            paddingLeft: 6,
            paddingRight: 12,
            paddingVertical: 4,
          }}
        >
          <Image source={mark} resizeMode="contain" style={{ width: 20, height: 20, borderRadius: 4, backgroundColor: "#FFFFFF" }} />
          <Text allowFontScaling={false} style={{ color: "#FFFFFF", fontSize: 12, fontWeight: "700" }}>
            {NEWS_NAME}
          </Text>
        </View>
      </View>
      <ScrollView
        style={{ flex: 1 }}
        nestedScrollEnabled
        // Only a story that is still too long at the smallest size scrolls; otherwise the swipe belongs to the news list.
        scrollEnabled={measured.height > room && step === SIZES.length - 1}
        showsVerticalScrollIndicator={false}
        onContentSizeChange={(_w, h) => setMeasured({ step, height: h })}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 8 }}
      >
        <Text
          accessibilityRole="header"
          maxFontSizeMultiplier={MAX_FONT}
          style={{ color: colors.foreground, fontWeight: "700", fontSize: size.title, lineHeight: size.titleLine }}
        >
          {title}
        </Text>
        <Text maxFontSizeMultiplier={MAX_FONT} style={{ color: colors.foreground, opacity: 0.88, fontSize: size.body, lineHeight: size.bodyLine }}>
          {body}
        </Text>
        {language ? (
          <Pressable
            onPress={language.onPress}
            accessibilityRole="button"
            accessibilityLabel={`${language.label}: ${language.value}. ${language.change}`}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              minHeight: 44,
              paddingHorizontal: 12,
              borderRadius: 12,
              backgroundColor: colors.secondary,
            }}
          >
            <Ionicons name="language" size={20} color={colors.primary} />
            <Text maxFontSizeMultiplier={MAX_FONT} numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14 }}>
              {language.label}: <Text style={{ fontWeight: "700" }}>{language.value}</Text>
            </Text>
            <Text maxFontSizeMultiplier={MAX_FONT} style={{ color: colors.primary, fontSize: 14, fontWeight: "700" }}>
              {language.change}
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>
      <View
        style={{
          height: FOOTER,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          paddingHorizontal: 16,
          borderTopWidth: 1,
          borderTopColor: colors.border,
        }}
      >
        <View style={{ flex: 1 }}>
          <Text maxFontSizeMultiplier={MAX_FONT} numberOfLines={1} style={{ color: colors.mutedForeground, fontSize: 12.5, fontWeight: "600" }}>
            {labels.time}
          </Text>
          <Text maxFontSizeMultiplier={MAX_FONT} numberOfLines={1} style={{ color: colors.mutedForeground, fontSize: 12.5 }}>
            {labels.position}
          </Text>
        </View>
        <Pressable
          onPress={onShare}
          disabled={!onShare}
          accessibilityRole="button"
          accessibilityLabel={labels.shareHint}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            minHeight: 44,
            paddingHorizontal: 16,
            borderRadius: 22,
            backgroundColor: "#128C4A",
            opacity: pressed ? 0.85 : 1,
          })}
        >
          <Ionicons name="logo-whatsapp" size={20} color="#FFFFFF" />
          <Text maxFontSizeMultiplier={MAX_FONT} style={{ color: "#FFFFFF", fontSize: 14, fontWeight: "700" }}>
            {labels.share}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
