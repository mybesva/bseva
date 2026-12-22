import {
  bookingEndTime,
  bookingSlotGroups,
  formatSlotDate,
  formatSlotTime,
  isSlotTooSoon,
  normalizeBookingSlots,
} from "@bseva/config";
import { formatPujaDuration } from "@bseva/locales";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { DatePickerField } from "@/components/DatePickerField";
import { TimePicker } from "@/components/TimePicker";
import { AppText, Card } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

const PERIOD_ICON = { morning: "partly-sunny-outline", afternoon: "sunny-outline", evening: "moon-outline" } as const;
const GAP = 8;

/**
 * Date first, then the puja time slots, for booking and rescheduling. A time already chosen is cleared when a new date
 * is too early for it. Any other time can be entered under "Choose Your Own Time".
 */
export function DateTimeSlots({
  date,
  time,
  onDateChange,
  onTimeChange,
  leadHours,
  timeZone = "Asia/Kolkata",
  durationMinutes,
  dateLabel,
  dateHint,
  dateError,
  timeError,
  onDateLayout,
  onTimeLayout,
}: {
  /** "yyyy-MM-dd", or "" when none is chosen. */
  date: string;
  /** "HH:MM", or "" when none is chosen. */
  time: string;
  onDateChange: (iso: string) => void;
  onTimeChange: (hm: string) => void;
  leadHours: number;
  timeZone?: string;
  durationMinutes?: number | null;
  dateLabel?: string;
  dateHint?: string;
  dateError?: string | null;
  timeError?: string | null;
  onDateLayout?: (e: LayoutChangeEvent) => void;
  onTimeLayout?: (e: LayoutChangeEvent) => void;
}) {
  const { colors } = useAppTheme();
  const { t, lang } = useI18n();
  const config = useQuery({ queryKey: ["public-config"], queryFn: () => apiClient.publicConfig() });
  const [cleared, setCleared] = useState(false);
  const [ownOpen, setOwnOpen] = useState(false);
  // Until the card is measured, a width that fits every screen, so the slots show at once.
  const window = useWindowDimensions();
  const [measuredWidth, setGridWidth] = useState(0);
  const gridWidth = measuredWidth || Math.max(200, window.width - 104);
  const groups = bookingSlotGroups(normalizeBookingSlots(config.data?.booking_slots));
  const hm = (time || "").slice(0, 5);
  const isSlot = groups.some((g) => g.times.includes(hm));
  const own = ownOpen || Boolean(hm && !isSlot);
  const zoneLabel = ["Asia/Kolkata", "Asia/Calcutta"].includes(timeZone) ? "IST" : timeZone.replace(/_/g, " ");
  const endsAt = hm ? bookingEndTime(hm, durationMinutes) : null;
  const duration = Number(durationMinutes) > 0 ? formatPujaDuration(lang, Number(durationMinutes)) : "";
  // Said at once, not only when continuing: an own time that is too early, or a slot after the timezone changed.
  const chosenTooSoon = Boolean(date && hm) && isSlotTooSoon(date, hm, leadHours, timeZone);
  const ownTooSoon = own && chosenTooSoon;
  const slotTooSoon = chosenTooSoon && !own;
  const timeMessage = timeError || (slotTooSoon || (cleared && !hm) ? t("booking.slots.tooSoon") : "");
  // Four in a row, three on a narrow phone.
  const columns = gridWidth >= 300 ? 4 : 3;
  const slotWidth = Math.floor((gridWidth - GAP * (columns - 1)) / columns);

  function chooseDate(iso: string) {
    onDateChange(iso);
    const tooSoon = Boolean(hm) && isSlotTooSoon(iso, hm, leadHours, timeZone);
    setCleared(tooSoon);
    if (tooSoon) onTimeChange("");
  }

  function chooseTime(next: string, fromOwn = false) {
    setCleared(false);
    setOwnOpen(fromOwn);
    onTimeChange(next);
  }

  return (
    <>
      <View onLayout={onDateLayout}>
        <DatePickerField
          value={date}
          onChange={chooseDate}
          leadHours={leadHours}
          label={dateLabel || t("booking.selectDate")}
          hint={dateHint}
          error={dateError}
          formatValue={(iso) => formatSlotDate(iso, lang)}
        />
      </View>
      <View onLayout={onTimeLayout} style={{ gap: 12 }}>
        {!date ? (
          <Card style={{ alignItems: "center", gap: 6, paddingVertical: 28, borderStyle: "dashed" }}>
            <Ionicons name="calendar-outline" size={30} color={colors.primary} />
            <AppText style={{ fontWeight: "700", textAlign: "center" }}>{t("booking.slots.selectDateFirst")}</AppText>
            <AppText variant="small" color={colors.mutedForeground} style={{ textAlign: "center" }}>
              {t("booking.slots.timesShowHere")}
            </AppText>
          </Card>
        ) : (
          <>
            <Card style={{ gap: 12, ...(timeMessage ? { borderColor: colors.destructive } : null) }}>
              <AppText variant="h3">
                {t("booking.slots.selectTime")} ({zoneLabel})
              </AppText>
              {timeMessage ? (
                <AppText variant="small" color={colors.destructive}>
                  {timeMessage}
                </AppText>
              ) : null}
              <View onLayout={(e) => setGridWidth(e.nativeEvent.layout.width)} style={{ gap: 14 }}>
                {groups.map(({ period, times }) => (
                  <View key={period} style={{ gap: 8 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Ionicons name={PERIOD_ICON[period]} size={20} color={colors.primary} />
                      <AppText style={{ fontWeight: "700" }}>{t(`booking.slots.${period}`)}</AppText>
                    </View>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP }}>
                      {times.map((slot) => {
                        const chosen = slot === hm && !ownOpen && !slotTooSoon;
                        const off = isSlotTooSoon(date, slot, leadHours, timeZone);
                        return (
                          <Pressable
                            key={slot}
                            disabled={off}
                            onPress={() => chooseTime(slot)}
                            accessibilityRole="button"
                            accessibilityLabel={formatSlotTime(slot)}
                            accessibilityState={{ selected: chosen, disabled: off }}
                            style={({ pressed }) => ({
                              width: slotWidth,
                              minHeight: 44,
                              alignItems: "center",
                              justifyContent: "center",
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: chosen ? colors.primary : colors.border,
                              backgroundColor: chosen ? colors.primary : off ? colors.muted : colors.card,
                              opacity: off ? 0.4 : pressed ? 0.75 : 1,
                            })}
                          >
                            <AppText
                              variant="small"
                              numberOfLines={1}
                              color={chosen ? colors.primaryForeground : colors.foreground}
                              style={{ fontWeight: chosen ? "700" : "500" }}
                            >
                              {formatSlotTime(slot)}
                            </AppText>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ))}
              </View>
              <View
                style={{
                  gap: 10,
                  padding: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderStyle: own ? "solid" : "dashed",
                  borderColor: colors.primary,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("booking.slots.ownTime")}
                  accessibilityState={{ expanded: own }}
                  onPress={() => {
                    if (!own) setOwnOpen(true);
                  }}
                  style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
                >
                  <Ionicons name="time-outline" size={24} color={colors.primary} />
                  <View style={{ flex: 1 }}>
                    <AppText style={{ fontWeight: "700" }}>{t("booking.slots.ownTime")}</AppText>
                    <AppText variant="small" color={colors.mutedForeground}>
                      {t("booking.slots.ownTimeHint")}
                    </AppText>
                  </View>
                  {own ? null : <Ionicons name="chevron-forward" size={20} color={colors.primary} />}
                </Pressable>
                {own ? <TimePicker value={hm} onChange={(next) => chooseTime(next, true)} /> : null}
                {ownTooSoon ? (
                  <AppText variant="small" color={colors.destructive}>
                    {t("booking.slots.tooSoon")}
                  </AppText>
                ) : null}
              </View>
            </Card>
            <View style={{ backgroundColor: "#1A2B4A", borderRadius: 12, padding: 12, gap: 2, alignItems: "center" }}>
              {hm && !chosenTooSoon ? (
                <>
                  <AppText variant="small" color="#FFFFFF">
                    {t("booking.slots.youSelected")}
                  </AppText>
                  <AppText color="#FFB366" style={{ fontWeight: "700", fontSize: 17, textAlign: "center" }}>
                    {formatSlotDate(date, lang)}, {formatSlotTime(hm)}
                  </AppText>
                  {endsAt || duration ? (
                    <AppText variant="small" color="#FFFFFF" style={{ textAlign: "center" }}>
                      {endsAt ? t("booking.slots.endsAround", { time: formatSlotTime(endsAt) }) : ""}
                      {duration ? ` (${duration})` : ""}
                    </AppText>
                  ) : null}
                </>
              ) : (
                <AppText variant="small" color="#FFFFFF" style={{ textAlign: "center" }}>
                  {t("booking.slots.prompt")}
                </AppText>
              )}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: 16, rowGap: 4 }}>
              {(
                [
                  ["available", colors.card, colors.border, 1],
                  ["selected", colors.primary, colors.primary, 1],
                  ["unavailable", colors.muted, colors.border, 0.5],
                ] as const
              ).map(([key, fill, edge, opacity]) => (
                <View key={key} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ width: 14, height: 14, borderRadius: 4, borderWidth: 1, borderColor: edge, backgroundColor: fill, opacity }} />
                  <AppText variant="small" color={colors.mutedForeground}>
                    {t(`booking.slots.${key}`)}
                  </AppText>
                </View>
              ))}
            </View>
          </>
        )}
      </View>
    </>
  );
}
