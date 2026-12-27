import { LANG_LABELS, type Lang } from "./constants";
import { translateWith, type TranslateVars } from "./translate";
import en from "./resources/en";
import hi from "./resources/hi";
import te from "./resources/te";
import mr from "./resources/mr";
import kn from "./resources/kn";
import ta from "./resources/ta";
import { coverage } from "./resources/coverage";
import { landingRedesign } from "./resources/landingRedesign";
import { customerLoginPage } from "./resources/customerLoginPage";
import { pujariLoginPage } from "./resources/pujariLoginPage";
import { aboutPage } from "./resources/aboutPage";
import { aboutApp } from "./resources/aboutApp";
import { contactPage } from "./resources/contactPage";
import { servicesPageRedesign } from "./resources/servicesPageRedesign";
import { mobileWelcome } from "./resources/mobileWelcome";
import { mobileCoverage } from "./resources/mobileCoverage";
import { webCoverage } from "./resources/webCoverage";
import { customerRequirements } from "./resources/customerRequirements";
import webUiGaps from "./resources/webUiGaps";
import { extras } from "./extras";
import { landing } from "./resources/landing";
import { gapTranslations } from "./resources/gapTranslations";
import { mlCustomer } from "./resources/mlCustomer";
import { mlCatalog } from "./resources/mlCatalog";
import { sevaLocales } from "./resources/seva";
import { paymentLocales } from "./resources/payments";
import { bookingSlotsLocales } from "./resources/bookingSlots";
import { headBookingsLocales } from "./resources/headBookings";
import { bookingWizardLocales } from "./resources/bookingWizard";
import { headRatingLocales } from "./resources/headRatings";
import { bookingLifecycleLocales } from "./resources/bookingLifecycle";
import { mobileScreenLocales } from "./resources/mobileScreens";
import { foodLocales } from "./resources/food";
import { newsLocales } from "./resources/news";

export {
  DEFAULT_LANG,
  FALLBACK_LANG,
  INTL_LOCALES,
  LANGS,
  LANG_ENGLISH_NAMES,
  LANG_LABELS,
  LANG_STORAGE_KEY,
  PREFERRED_LANGUAGES,
  isLang,
  normalizeLang,
  type Lang,
} from "./constants";
export {
  collectKeys,
  getMissingTranslationKeys,
  interpolate,
  missingKeysAgainst,
  resetMissingTranslationKeys,
  type TranslateVars,
} from "./translate";
export {
  formatCurrencyPaise,
  formatDisplayDate,
  formatDisplayDateTime,
  formatLongDate,
  formatNumber,
  formatSlot,
  formatTime,
} from "./format";
export {
  PUJA_OM,
  PUJA_SWASTIKA,
  formatPujaTitleText,
  stripPujaTitleMarks,
} from "./pujaTitle";

export { ERROR_CODE_KEYS, errorKeyForCode, parseApiErrorDetail } from "./errors";

/** English is copied first so missing locale keys fall back without showing raw keys. */
const base: Record<string, string> = {
  ...en,
  ...coverage.en,
  ...webCoverage.en,
  ...mobileCoverage.en,
  ...customerRequirements.en,
  ...webUiGaps,
  ...extras.en,
  ...landing.en,
  ...landingRedesign.en,
  ...customerLoginPage.en,
  ...pujariLoginPage.en,
  ...aboutPage.en,
  ...contactPage.en,
  ...servicesPageRedesign.en,
  ...mobileWelcome.en,
  ...sevaLocales.en,
  ...paymentLocales.en,
  ...bookingWizardLocales.en,
  ...bookingSlotsLocales.en,
  ...headBookingsLocales.en,
  ...headRatingLocales.en,
  ...bookingLifecycleLocales.en,
  ...mobileScreenLocales.en,
  ...newsLocales.en,
  ...foodLocales.en,
};

function localeDict(lang: Exclude<Lang, "en">, locale: Record<string, string>): Record<string, string> {
  return {
    ...locale,
    ...coverage[lang],
    ...webCoverage[lang],
    ...mobileCoverage[lang],
    ...customerRequirements[lang],
    ...webUiGaps,
    ...extras[lang],
    ...landing[lang],
    ...landingRedesign[lang],
    ...customerLoginPage[lang],
    ...pujariLoginPage[lang],
    ...aboutPage[lang],
    ...aboutApp[lang],
    ...contactPage[lang],
    ...servicesPageRedesign[lang],
    ...mobileWelcome[lang],
    ...gapTranslations[lang],
    ...bookingWizardLocales[lang],
    ...bookingSlotsLocales[lang],
    ...headBookingsLocales[lang],
    ...headRatingLocales[lang],
    ...bookingLifecycleLocales[lang],
    ...mobileScreenLocales[lang],
    ...newsLocales[lang],
    ...foodLocales[lang],
  };
}

export const localeOverrides: Record<Exclude<Lang, "en">, Record<string, string>> = {
  hi: { ...localeDict("hi", hi), ...sevaLocales.hi, ...paymentLocales.hi },
  te: { ...localeDict("te", te), ...sevaLocales.te, ...paymentLocales.te },
  mr: { ...localeDict("mr", mr), ...sevaLocales.mr, ...paymentLocales.mr },
  kn: { ...localeDict("kn", kn), ...sevaLocales.kn, ...paymentLocales.kn },
  ta: { ...localeDict("ta", ta), ...sevaLocales.ta, ...paymentLocales.ta },
  ml: { ...localeDict("ml", {}), ...mlCatalog, ...mlCustomer, ...sevaLocales.ml, ...paymentLocales.ml },
};

export const dictionaries: Record<Lang, Record<string, string>> = {
  en: base,
  hi: { ...base, ...localeOverrides.hi },
  te: { ...base, ...localeOverrides.te },
  mr: { ...base, ...localeOverrides.mr },
  kn: { ...base, ...localeOverrides.kn },
  ta: { ...base, ...localeOverrides.ta },
  ml: { ...base, ...localeOverrides.ml },
};

export function translate(lang: Lang | string, key: string, vars?: TranslateVars): string {
  return translateWith(dictionaries, lang, key, vars);
}

export function tFor(lang: Lang | string) {
  return (key: string, vars?: TranslateVars) => translate(lang, key, vars);
}

export function formatPujaDuration(lang: Lang | string, minutes: number | null | undefined): string {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  if (!total) return "";
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  // Each part takes its own singular/plural form: "1 Hour 30 Minutes", "2 Hours", "1 Minute".
  const parts: string[] = [];
  if (hours) parts.push(translate(lang, "web.booking.durationHours", { count: hours }));
  if (mins) parts.push(translate(lang, "web.booking.durationMinutes", { count: mins }));
  return parts.join(" ");
}

/** Minutes for the chosen package: Premium can have its own duration; without one it takes as long as Standard. */
export function packageDurationMinutes(
  service: { duration_minutes?: number | null; premium_duration_minutes?: number | null } | null | undefined,
  pkg: string
): number {
  const own = pkg === "premium" ? Number(service?.premium_duration_minutes) || 0 : 0;
  return own || Number(service?.duration_minutes) || 0;
}

/** A puja's duration, giving both when Premium differs: "2 Hours Standard · 3 Hours Premium". */
export function formatPackageDurations(
  lang: Lang | string,
  standardMinutes: number | null | undefined,
  premiumMinutes: number | null | undefined
): string {
  const standard = formatPujaDuration(lang, standardMinutes);
  if (!standard || !premiumMinutes || Number(premiumMinutes) === Number(standardMinutes)) return standard;
  return `${standard} ${translate(lang, "booking.standard")} · ${formatPujaDuration(lang, premiumMinutes)} ${translate(lang, "booking.premium")}`;
}

export { LANG_LABELS as labels };
export {
  ABOUT_APPROVED,
  ABOUT_APPROVED_I18N_KEYS,
  aboutText,
  type AboutApprovedField,
} from "./aboutContent";
