import { useState } from "react";
import { Modal, Platform, Pressable, View } from "react-native";
import DateTimePicker, { DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { Ionicons } from "@expo/vector-icons";
import { AppText, Field, PrimaryButton } from "@/components/ui";
import { useAppTheme } from "@/theme/ThemeContext";
import { useI18n } from "@/providers/I18nProvider";

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function parseHm(value: string): { h: number; m: number } {
  const [hs, ms] = (value || "10:00").split(":");
  const h = Math.min(23, Math.max(0, Number(hs) || 0));
  const m = Math.min(59, Math.max(0, Number(ms) || 0));
  return { h, m };
}

function hmToDate(h: number, m: number) {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d;
}

function dateToHm(d: Date) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Web-like time: one typable field, and a clock button that opens the native picker (a dialog on Android, a
 * bottom sheet with Done on iOS). iOS used to render its inline "compact" picker under the field as well, so the
 * time showed twice ("10:00" and a "10:00 AM" pill).
 */
export function TimePicker({ value, onChange }: { value: string; onChange: (hhmm: string) => void }) {
  const { colors } = useAppTheme();
  const { t } = useI18n();
  // An emptied field stays empty (showing the placeholder) instead of displaying a time that is not set.
  const display = (value || "").slice(0, 5);
  const { h, m } = parseHm(display);
  const [open, setOpen] = useState(false);
  const [iosDraft, setIosDraft] = useState(() => hmToDate(h, m));

  function commitHm(raw: string) {
    const cleaned = raw.replace(/[^\d:]/g, "").slice(0, 5);
    if (/^\d{2}:\d{2}$/.test(cleaned)) {
      const parsed = parseHm(cleaned);
      onChange(`${pad(parsed.h)}:${pad(parsed.m)}`);
    } else {
      onChange(cleaned);
    }
  }

  function openPicker() {
    setIosDraft(hmToDate(h, m));
    setOpen(true);
  }

  function onAndroidChange(event: DateTimePickerEvent, selected?: Date) {
    setOpen(false);
    if (event.type === "set" && selected) onChange(dateToHm(selected));
  }

  const timeLabel = t("web.booking.time") === "web.booking.time" ? "Time" : t("web.booking.time");

  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
        <Pressable style={{ flex: 1 }} onPress={openPicker} accessibilityRole="button" accessibilityLabel={timeLabel}>
          <Field
            label={timeLabel}
            value={display}
            onChangeText={commitHm}
            keyboardType="numbers-and-punctuation"
            placeholder="10:00"
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={timeLabel}
          onPress={openPicker}
          style={{
            marginBottom: 4,
            minWidth: 48,
            minHeight: 48,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors.border,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.card,
          }}
        >
          <Ionicons name="time-outline" size={22} color={colors.primary} />
        </Pressable>
      </View>
      {Platform.OS === "android" && open ? (
        <DateTimePicker mode="time" display="default" is24Hour value={hmToDate(h, m)} onChange={onAndroidChange} />
      ) : null}
      {Platform.OS === "ios" ? (
        <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
          <View style={{ flex: 1, justifyContent: "flex-end" }}>
            <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)" }} onPress={() => setOpen(false)} />
            <View
              style={{
                backgroundColor: colors.background,
                borderTopLeftRadius: 16,
                borderTopRightRadius: 16,
                padding: 16,
                paddingBottom: 28,
                gap: 12,
              }}
            >
              <AppText variant="h3">{timeLabel}</AppText>
              <DateTimePicker
                mode="time"
                display="spinner"
                value={iosDraft}
                onChange={(_e, selected) => selected && setIosDraft(selected)}
                textColor={colors.foreground}
              />
              <PrimaryButton
                title={t("common.done")}
                onPress={() => {
                  onChange(dateToHm(iosDraft));
                  setOpen(false);
                }}
              />
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}
