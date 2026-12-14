import { Ionicons } from "@expo/vector-icons";
import { radius } from "@bseva/tokens";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { Modal, Platform, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { pickFile, pickFromCamera, pickFromLibrary, type PickedMedia } from "@/components/MediaPicker";
import { AppText, PrimaryButton } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { useAppTheme } from "@/theme/ThemeContext";
import { statusColors, statusLabel } from "./supportChat";

/** True while the screen is focused; drives polling so hidden screens stay quiet. */
export function useScreenFocused() {
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return focused;
}

export function ChatStatusChip({ status, label }: { status?: string | null; label?: string | null }) {
  const { t } = useI18n();
  const { bg, fg } = statusColors(status);
  const text = statusLabel(t, status, label);
  if (!text) return null;
  return (
    <View style={{ backgroundColor: bg, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2, alignSelf: "flex-start" }}>
      <Text style={{ color: fg, fontSize: 11, fontWeight: "700" }}>{text}</Text>
    </View>
  );
}

/** Two-line title for the navy header (title + small subtitle). */
export function ChatHeaderTitle({ title, subtitle }: { title: string; subtitle?: string | null }) {
  const { colors } = useAppTheme();
  return (
    <View>
      <AppText variant="h3" color={colors.white} numberOfLines={1}>
        {title}
      </AppText>
      {subtitle ? (
        <AppText variant="small" color={colors.white} numberOfLines={1} style={{ opacity: 0.85, fontSize: 12 }}>
          {subtitle}
        </AppText>
      ) : null}
    </View>
  );
}

export function TopicChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  const { colors } = useAppTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected: active }}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 8,
        minHeight: 36,
        justifyContent: "center",
        borderRadius: radius.pill,
        borderWidth: 1,
        borderColor: active ? colors.navy : colors.border + "66",
        backgroundColor: active ? colors.navy : colors.card,
      }}
    >
      <Text style={{ color: active ? colors.white : colors.foreground, fontWeight: "600", fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

/** Camera / photos / PDF choice for a chat attachment. */
export function AttachSheet({
  visible,
  onClose,
  onPicked,
}: {
  visible: boolean;
  onClose: () => void;
  onPicked: (file: PickedMedia) => void;
}) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const [busy, setBusy] = useState(false);
  const camera = {
    title: t("mobile.camera"),
    message: t("mobile.cameraPermission"),
    unavailable: t("mobile.cameraUnavailable"),
    openSettings: t("mobile.openSettings"),
  };
  const library = { title: t("mobile.photos"), message: t("mobile.photosPermission"), openSettings: t("mobile.openSettings") };

  async function choose(fn: () => Promise<PickedMedia | null>) {
    if (busy) return;
    setBusy(true);
    // iOS cannot open the picker while this sheet is still on screen: close it first.
    onClose();
    await new Promise((resolve) => setTimeout(resolve, Platform.OS === "ios" ? 450 : 60));
    try {
      const file = await fn();
      if (file) onPicked(file);
    } catch {
      /* the picker shows its own permission alerts */
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: "#0006" }} onPress={onClose} accessibilityLabel={t("common.cancel")} />
      <SafeAreaView edges={["bottom"]} style={{ backgroundColor: colors.card, borderTopLeftRadius: 16, borderTopRightRadius: 16 }}>
        <View style={{ padding: 16, gap: 10 }}>
          <AppText variant="h3">{t("chat.attach")}</AppText>
          <PrimaryButton
            icon="camera-outline"
            title={t("mobile.takePhoto")}
            variant="navy"
            disabled={busy}
            onPress={() => void choose(() => pickFromCamera(camera))}
          />
          <PrimaryButton
            icon="images-outline"
            title={t("mobile.choosePhotos")}
            variant="outline"
            disabled={busy}
            onPress={() => void choose(() => pickFromLibrary(library))}
          />
          <PrimaryButton
            icon="document-outline"
            title={t("mobile.chooseFile")}
            variant="outline"
            disabled={busy}
            onPress={() => void choose(pickFile)}
          />
          <PrimaryButton title={t("common.cancel")} variant="ghost" onPress={onClose} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

/** Picked file, before sending: name + remove button. */
export function PendingAttachment({ name, onRemove }: { name: string; onRemove: () => void }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const pdf = /\.pdf$/i.test(name);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        borderWidth: 1,
        borderColor: colors.border + "66",
        borderRadius: radius.md,
        paddingHorizontal: 10,
        paddingVertical: 6,
        backgroundColor: colors.card,
      }}
    >
      <Ionicons name={pdf ? "document-text-outline" : "image-outline"} size={18} color={colors.navy} />
      <AppText variant="small" numberOfLines={1} style={{ flex: 1 }}>
        {name}
      </AppText>
      <Pressable onPress={onRemove} hitSlop={10} accessibilityRole="button" accessibilityLabel={t("chat.removeAttachment")}>
        <Ionicons name="close-circle" size={20} color={colors.mutedForeground} />
      </Pressable>
    </View>
  );
}
