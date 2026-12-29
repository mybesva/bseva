import { formatSlotTime } from "@bseva/config";
import { useState } from "react";
import { Modal, Platform, Pressable, View } from "react-native";
import DateTimePicker, { DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { Ionicons } from "@expo/vector-icons";
import { AppText, PrimaryButton } from "@/components/ui";
import { useAppTheme } from "@/theme/ThemeContext";
import { useI18n } from "@/providers/I18nProvider";

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function hmToDate(value: string) {
  const [h, m] = (/^\d{2}:\d{2}/.test(value) ? value : "10:00").split(":").map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d;
}

function dateToHm(d: Date) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * A time shown with AM / PM. Tapping it opens the native picker: a dialog on Android, a bottom sheet with Done on iOS.
 * `value` and `onChange` use "HH:MM"; "" means no time chosen yet.
 * `title` names the time when it is not a puja booking time.
 */
export function TimePicker({ value, onChange, title }: { value: string; onChange: (hhmm: string) => void; title?: string }) {
  const { colors } = useAppTheme();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [iosDraft, setIosDraft] = useState(() => hmToDate(value));
  const label = title ?? t("web.booking.time");

  function onAndroidChange(event: DateTimePickerEvent, selected?: Date) {
    setOpen(false);
    if (event.type === "set" && selected) onChange(dateToHm(selected));
  }

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label} ${formatSlotTime(value)}`.trim()}
        onPress={() => {
          setIosDraft(hmToDate(value));
          setOpen(true);
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          minHeight: 48,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.border,
          paddingHorizontal: 14,
          backgroundColor: colors.card,
        }}
      >
        <AppText style={value ? { fontWeight: "700" } : undefined} color={value ? colors.foreground : colors.mutedForeground}>
          {formatSlotTime(value) || t("booking.slots.selectTime")}
        </AppText>
        <Ionicons name="time-outline" size={22} color={colors.primary} />
      </Pressable>
      {Platform.OS === "android" && open ? (
        <DateTimePicker mode="time" display="default" is24Hour={false} value={hmToDate(value)} onChange={onAndroidChange} />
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
              <AppText variant="h3">{label}</AppText>
              <DateTimePicker
                mode="time"
                display="spinner"
                locale="en_US"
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
