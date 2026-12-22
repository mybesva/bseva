import { useState, type ReactNode } from "react";
import {
  bookingEndTime,
  bookingSlotGroups,
  formatSlotDate,
  formatSlotTime,
  isSlotTooSoon,
  normalizeBookingSlots,
} from "@bseva/config";
import { formatPujaDuration } from "@bseva/locales";
import { CalendarDays, Clock, Moon, Sun, Sunrise } from "lucide-react";
import { format } from "date-fns";
import { Calendar } from "@/components/ui/calendar";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n/I18nProvider";
import { usePublicConfig } from "@/hooks/usePublicConfig";
import { isCalendarDayDisabled } from "@/lib/bookingLeadTime";
import { cn } from "@/lib/utils";

const PERIOD_ICON = { morning: Sunrise, afternoon: Sun, evening: Moon } as const;

/**
 * Date calendar and puja time slots, for booking and rescheduling. The slots always show beside the calendar on a wide
 * screen; on a phone they appear once a date is chosen. A time already chosen is cleared when a new date is too early
 * for it. Any other time can be entered under "Choose Your Own Time".
 */
export default function DateTimeSlots({
  date,
  time,
  onDateChange,
  onTimeChange,
  leadHours,
  timeZone = "Asia/Kolkata",
  durationMinutes,
  dateError,
  timeError,
  dateNote,
  stacked = false,
}: {
  date: Date | undefined;
  /** "HH:MM", or "" when none is chosen. */
  time: string;
  onDateChange: (date: Date | undefined) => void;
  onTimeChange: (time: string) => void;
  leadHours: number;
  timeZone?: string;
  durationMinutes?: number | null;
  dateError?: string;
  timeError?: string;
  /** Shown under the calendar (notice period, panchangam). */
  dateNote?: ReactNode;
  /** One column at every width, for a narrow dialog. */
  stacked?: boolean;
}) {
  const { t, lang } = useI18n();
  const { config } = usePublicConfig();
  const [cleared, setCleared] = useState(false);
  const [ownOpen, setOwnOpen] = useState(false);
  const groups = bookingSlotGroups(normalizeBookingSlots(config.booking_slots));
  const dateIso = date ? format(date, "yyyy-MM-dd") : "";
  const hm = (time || "").slice(0, 5);
  const isSlot = groups.some((g) => g.times.includes(hm));
  const own = ownOpen || Boolean(hm && !isSlot);
  const zoneLabel = ["Asia/Kolkata", "Asia/Calcutta"].includes(timeZone) ? "IST" : timeZone.replace(/_/g, " ");
  const endsAt = hm ? bookingEndTime(hm, durationMinutes) : null;
  const duration = Number(durationMinutes) > 0 ? formatPujaDuration(lang, Number(durationMinutes)) : "";
  // Said at once, not only when continuing: an own time that is too early, or a slot after the timezone changed.
  const chosenTooSoon = Boolean(dateIso && hm) && isSlotTooSoon(dateIso, hm, leadHours, timeZone);
  const ownTooSoon = own && chosenTooSoon;
  const slotTooSoon = chosenTooSoon && !own;
  const timeMessage = timeError || (slotTooSoon || (cleared && !hm) ? t("booking.slots.tooSoon") : "");

  function chooseDate(next: Date | undefined) {
    // Clicking the chosen day again keeps it: a date is needed anyway.
    if (!next) return;
    onDateChange(next);
    const tooSoon = Boolean(hm) && isSlotTooSoon(format(next, "yyyy-MM-dd"), hm, leadHours, timeZone);
    setCleared(tooSoon);
    if (tooSoon) onTimeChange("");
  }

  function chooseTime(next: string, fromOwn = false) {
    setCleared(false);
    setOwnOpen(fromOwn);
    onTimeChange(next);
  }

  return (
    <div className="space-y-4">
      <div className={cn("grid gap-4", !stacked && "md:grid-cols-[19rem_minmax(0,1fr)]")}>
        <section
          data-booking-field="bookingDate"
          className={cn("rounded-xl border bg-card p-4 space-y-3", dateError && "border-destructive")}
        >
          <h4 className="font-semibold text-foreground">
            {t("booking.selectDate")} <span className="text-destructive">*</span>
          </h4>
          <Calendar
            mode="single"
            selected={date}
            defaultMonth={date}
            onSelect={chooseDate}
            disabled={(day) => isCalendarDayDisabled(day, leadHours)}
            className="w-full p-0 bg-transparent [--cell-size:--spacing(9)]"
            classNames={{ root: "w-full" }}
          />
          {dateError ? (
            <p role="alert" className="text-xs text-destructive">
              {dateError}
            </p>
          ) : null}
          {dateNote}
        </section>

        {!date ? (
          <div
            className={cn(
              "flex flex-col items-center gap-1 rounded-xl border border-dashed bg-card/60 px-4 py-8 text-center",
              !stacked && "md:hidden",
            )}
          >
            <span className="mb-1 flex size-12 items-center justify-center rounded-full bg-primary/10">
              <CalendarDays className="size-6 text-primary" aria-hidden />
            </span>
            <p className="font-semibold text-foreground">{t("booking.slots.selectDateFirst")}</p>
            <p className="text-sm text-muted-foreground">{t("booking.slots.timesShowHere")}</p>
          </div>
        ) : null}

        <section
          data-booking-field="bookingTime"
          className={cn(
            "rounded-xl border bg-card p-4 space-y-4",
            timeMessage && "border-destructive",
            !date && (stacked ? "hidden" : "hidden md:block"),
          )}
        >
          <h4 className="font-semibold text-foreground">
            {t("booking.slots.selectTime")} ({zoneLabel}) <span className="text-destructive">*</span>
          </h4>
          {timeMessage ? (
            <p role="alert" className="text-xs text-destructive">
              {timeMessage}
            </p>
          ) : null}
          {groups.map(({ period, times }) => {
            const Icon = PERIOD_ICON[period];
            return (
              <div key={period} role="group" aria-label={t(`booking.slots.${period}`)} className="space-y-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <span className="flex size-7 items-center justify-center rounded-full bg-primary/10">
                    <Icon className="size-4 text-primary" aria-hidden />
                  </span>
                  {t(`booking.slots.${period}`)}
                </p>
                <div className="grid grid-cols-3 gap-2 min-[360px]:grid-cols-4 lg:grid-cols-5">
                  {times.map((slot) => {
                    const chosen = slot === hm && !ownOpen && !slotTooSoon;
                    const off = Boolean(dateIso) && isSlotTooSoon(dateIso, slot, leadHours, timeZone);
                    return (
                      <button
                        key={slot}
                        type="button"
                        disabled={off}
                        aria-pressed={chosen}
                        onClick={() => chooseTime(slot)}
                        className={cn(
                          "h-10 whitespace-nowrap rounded-lg border px-1 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                          chosen
                            ? "border-primary bg-primary font-bold text-primary-foreground"
                            : off
                              ? "cursor-not-allowed border-transparent bg-muted-foreground/10 text-muted-foreground/50"
                              : "border-border/60 bg-card text-foreground hover:border-primary hover:bg-primary/5",
                        )}
                      >
                        {formatSlotTime(slot)}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary p-3",
              own ? "bg-primary/10" : "border-dashed",
            )}
          >
            <button
              type="button"
              aria-expanded={own}
              onClick={() => {
                if (!own) setOwnOpen(true);
              }}
              className="flex flex-1 items-center gap-3 text-left"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10">
                <Clock className="size-4 text-primary" aria-hidden />
              </span>
              <span>
                <span className="block text-sm font-semibold text-foreground">{t("booking.slots.ownTime")}</span>
                <span className="block text-xs text-muted-foreground">{t("booking.slots.ownTimeHint")}</span>
              </span>
            </button>
            {own ? (
              <Input
                type="time"
                aria-label={t("booking.slots.ownTime")}
                value={hm}
                onChange={(e) => chooseTime(e.target.value, true)}
                className="w-36 bg-card"
              />
            ) : null}
            {ownTooSoon ? (
              <p role="alert" className="w-full text-xs text-destructive">
                {t("booking.slots.tooSoon")}
              </p>
            ) : null}
          </div>
        </section>
      </div>

      <div
        aria-live="polite"
        className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-xl bg-[#1A2B4A] px-4 py-3 text-center text-sm text-white"
      >
        {date && hm && !chosenTooSoon ? (
          <>
            <span>{t("booking.slots.youSelected")}</span>
            <span className="text-base font-bold text-[#FFB366]">
              {formatSlotDate(dateIso, lang)}, {formatSlotTime(hm)}
            </span>
            {endsAt ? (
              <span>
                {t("booking.slots.endsAround", { time: formatSlotTime(endsAt) })}
                {duration ? ` (${duration})` : ""}
              </span>
            ) : duration ? (
              <span>({duration})</span>
            ) : null}
          </>
        ) : (
          <span>{t("booking.slots.prompt")}</span>
        )}
      </div>
      <ul className={cn("flex flex-wrap justify-center gap-x-5 gap-y-1 text-xs text-muted-foreground", !date && "max-md:hidden")}>
        {(
          [
            ["available", "border-border bg-card"],
            ["selected", "border-primary bg-primary"],
            ["unavailable", "border-transparent bg-muted-foreground/20"],
          ] as const
        ).map(([key, box]) => (
          <li key={key} className="flex items-center gap-1.5">
            <span className={cn("size-3.5 rounded border", box)} aria-hidden />
            {t(`booking.slots.${key}`)}
          </li>
        ))}
      </ul>
    </div>
  );
}
