import {
  bookingLeadNotice,
  buildCreateBookingPayload,
  composePhysicalServiceAddress,
  savedAddressLines,
  customerBookablePackages,
  defaultBookingSlot,
  formatSlotTime,
  isBookingDateTimeBeforeLead,
  isCalendarDayDisabled,
  isDeathRelatedService,
  isSlotTooSoon,
  rupees,
  VIRTUAL_COUNTRIES,
  type CustomerBookablePackage,
} from "@bseva/config";
import { formatPujaDuration, packageDurationMinutes } from "@bseva/locales";
import type { BookingPreparation, CustomerAddress, LegalPolicy, Quote } from "@bseva/types";
import { formatAddressLines } from "@bseva/validation";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, Switch, View, type LayoutChangeEvent } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { BookingMapLocation } from "@/components/BookingMapLocation";
import { DatePickerField } from "@/components/DatePickerField";
import { DateTimeSlots } from "@/components/DateTimeSlots";
import { SelectField } from "@/components/SelectField";
import { MuhurtaConsultation, type MuhurtaReceipt } from "@/components/MuhurtaConsultation";
import { InlineLink } from "@/components/InlineLink";
import { LegalAcceptRow } from "@/components/LegalAcceptRow";
import { ScreenHeader } from "@/components/ScreenHeader";
import { PujaTitle } from "@/components/PujaTitle";
import { AppText, Card, ChoiceChips, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { apiClient } from "@/services/api";
import { openHostedCheckout } from "@/services/onlinePayment";
import { useAppTheme } from "@/theme/ThemeContext";
import { useAuth } from "@/providers/AuthProvider";
import { useI18n } from "@/providers/I18nProvider";
import { formatDisplayDate } from "@/utils/formatDate";
import { shareServiceSamagriList } from "@/utils/samagriListShare";

type BookingDraft = {
  idempotencyKey: string;
  step: number;
  pkg: CustomerBookablePackage;
  mode: "in_person" | "virtual";
  calendar: string;
  date: string;
  time: string;
  address: string;
  city: string;
  lat: number | null;
  lng: number | null;
  includeSamagri: boolean;
  includeAlankaram: boolean;
  includeFood: boolean;
  customerCountry: string;
  customerTimezone: string;
  instructions: string;
  recurring: string;
  recurringCount: string;
  selectedDates: string[];
  doorNumber: string;
  landmark: string;
  locationSelection: string;
  newAddressLabel: string;
};

type StoredDraft = Partial<BookingDraft> & { addressMode?: "saved" | "new" };

/** Step-2 inputs that can show a validation message. */
type Step2Field = "date" | "time" | "address" | "map" | "door" | "street" | "pin" | "city";

/** The saved address's map pin, or null for older addresses saved without one. */
function savedLocationPin(addr: CustomerAddress): { lat: number; lng: number } | null {
  if (addr.latitude == null || addr.longitude == null) return null;
  const lat = Number(addr.latitude);
  const lng = Number(addr.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

function savedLocationLabel(addr: CustomerAddress) {
  return (
    String(addr.label || "").trim() ||
    String(addr.location_label || "").trim() ||
    String(addr.address || "").trim() ||
    formatAddressLines(addr)
  );
}

/** The second line of a saved address's card: street and PIN (its name is shown above it and the city below). */
function savedAddressDetail(addr: CustomerAddress): string | null {
  const name = String(addr.label || "").trim();
  const street = [addr.address_line1, addr.address_line2, addr.pincode]
    .map((x) => String(x || "").trim())
    .filter(Boolean)
    .join(", ");
  const detail = street || String(addr.address || "").trim() || String(addr.location_label || "").trim();
  if (detail && detail !== name) return detail;
  return name ? null : savedLocationLabel(addr);
}

function newIdempotencyKey(slug: string) {
  return `mobile-${slug}-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

// The admin-managed cancellation policy names one refund destination ("... refund to your Customer Wallet"); the
// percentages stay as written and where the refund goes is shown separately, for the payment method used.
function refundPointBody(body: string): string {
  return body.replace(/\s+to\s+(your\s+)?Customer Wallet(?=[.,;]|$)/i, "");
}

function refundDestinationKey(method: "cashfree" | "wallet" | "either"): string {
  return method === "cashfree" ? "pay.refundToOriginal" : method === "wallet" ? "pay.refundToWallet" : "pay.refundEither";
}

export default function BookService() {
  const { slug, initialMode } = useLocalSearchParams<{ slug: string; initialMode?: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const { colors } = useAppTheme();
  const { lang, t } = useI18n();
  // The exact notice period ("1 hour", "36 hours", "3 days"); the old buckets turned 1 hour into "2 hours".
  const leadText = (hours: number) => {
    const notice = bookingLeadNotice(hours);
    return notice.key === "booking.leadDays" ? t(notice.key, { days: notice.days }) : t(notice.key, { count: notice.count });
  };
  const serviceQ = useQuery({ queryKey: ["service", slug, lang], queryFn: () => apiClient.getService(slug), enabled: !!slug });
  const profileQ = useQuery({ queryKey: ["customer-profile"], queryFn: () => apiClient.getCustomerProfile() as Promise<Record<string, string | number | null>> });
  const addressesQ = useQuery({ queryKey: ["customer-addresses"], queryFn: () => apiClient.listCustomerAddresses() });
  const walletQ = useQuery({ queryKey: ["wallet"], queryFn: () => apiClient.getWallet() as Promise<{ wallet?: { balance_paise?: number }; balance_paise?: number }> });
  const configQ = useQuery({ queryKey: ["public-config"], queryFn: () => apiClient.publicConfig() });
  // Online checkout only when the server reports the gateway configured. The wallet is offered too, unless
  // Super Admin has switched the customer wallet off: then customers pay online only.
  const paymentConfigQ = useQuery({ queryKey: ["payment-config"], queryFn: () => apiClient.paymentConfig() });
  const onlineEnabled = Boolean(paymentConfigQ.data?.online_enabled);
  const walletEnabled = paymentConfigQ.data?.wallet_enabled !== false;
  const [payMethod, setPayMethod] = useState<"cashfree" | "wallet" | null>(null);
  const method = !walletEnabled ? "cashfree" : payMethod ?? (onlineEnabled ? "cashfree" : "wallet");
  const legalQ = useQuery({
    queryKey: ["legal-policies"],
    queryFn: () => apiClient.legal() as Promise<LegalPolicy[]>,
  });
  const svc = serviceQ.data;
  const samagriListQ = useQuery({
    queryKey: ["service-samagri-list", svc?.id, lang],
    queryFn: () => apiClient.servicePreparation(svc!.id) as Promise<BookingPreparation>,
    enabled: Boolean(svc?.id),
  });
  const [step, setStep] = useState(1);
  const [samagriBusy, setSamagriBusy] = useState(false);
  const [pkg, setPkg] = useState<CustomerBookablePackage>("standard");
  const [mode, setMode] = useState<"in_person" | "virtual">(initialMode === "virtual" ? "virtual" : "in_person");
  const [calendar] = useState("lunar");
  // Neither is filled in for the customer: a preset day was easily booked by mistake.
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [lat, setLat] = useState<number | null>(null);
  const [lng, setLng] = useState<number | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  // What the customer switched on (kept in the draft). It only counts while the kit is on sale for this puja, so a
  // draft from before the admin turned it off never adds the kit.
  const [samagriChosen, setIncludeSamagri] = useState(false);
  const samagriKitForSale = svc?.samagri_available !== false && svc?.samagri_kit_addon_enabled === true;
  const includeSamagri = samagriChosen && samagriKitForSale;
  const [includeAlankaram, setIncludeAlankaram] = useState(false);
  const [includeFood, setIncludeFood] = useState(false);
  const [customerCountry, setCustomerCountry] = useState("IN");
  const [customerTimezone, setCustomerTimezone] = useState(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata";
    } catch {
      return "Asia/Kolkata";
    }
  });
  const [terms, setTerms] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [recurring, setRecurring] = useState("none");
  const [recurringCount, setRecurringCount] = useState("4");
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [doorNumber, setDoorNumber] = useState("");
  const [landmark, setLandmark] = useState("");
  const [newAddressLabel, setNewAddressLabel] = useState("");
  const [bookingDistrict, setBookingDistrict] = useState("");
  const [bookingState, setBookingState] = useState("");
  const [bookingPincode, setBookingPincode] = useState("");
  const [locationSelection, setLocationSelection] = useState("new");
  const restoredAddressFromDraft = useRef(false);
  const defaultLocationApplied = useRef(false);
  const [muhurtaReceipt, setMuhurtaReceipt] = useState<MuhurtaReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Step-2 validation is shown under the field it is about (the top-of-screen banner was out of sight at "Next").
  const [fieldError, setFieldError] = useState<{ field: Step2Field; message: string } | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  // Field positions for scrolling a message into view. Location fields are measured inside the location block.
  const fieldY = useRef<Partial<Record<Step2Field | "location", number>>>({});
  const pendingFocus = useRef<Step2Field | null>(null);
  const [pending, setPending] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey(slug || "service"));
  const [serviceAvailable, setServiceAvailable] = useState<boolean | null>(null);
  const [unavailableMessage, setUnavailableMessage] = useState<string | null>(null);
  const draftKey = `bseva.booking-draft.${slug}`;
  const [storedDraft, setStoredDraft] = useState<StoredDraft | null>(null);
  const restoredDraft = useRef(false);
  const panchang = useQuery({
    queryKey: ["panchang", date, calendar],
    queryFn: () => apiClient.panchang(date, calendar) as Promise<Record<string, unknown>>,
    enabled: step >= 2 && Boolean(date),
  });
  useEffect(() => {
    if (!hydrated) return;
    // Only a new address starts from the profile's map position: a saved address keeps its own pin, and one saved
    // without a pin must not silently take the profile's coordinates.
    if (locationSelection !== "new") return;
    if (lat != null && lng != null) return;
    const rawLat = profileQ.data?.latitude;
    const rawLng = profileQ.data?.longitude;
    if (rawLat == null || rawLng == null || rawLat === "") return;
    const plat = Number(rawLat);
    const plng = Number(rawLng);
    if (!Number.isFinite(plat) || !Number.isFinite(plng) || (plat === 0 && plng === 0)) return;
    setLat(plat);
    setLng(plng);
  }, [hydrated, profileQ.data, lat, lng, locationSelection]);

  // A booking left unfinished on this puja is never restored silently (it used to reopen on "Step 4 of 4" with an
  // old date). It is offered once the puja, and so its notice period, has loaded; see the effect after leadHours.
  useEffect(() => {
    if (!slug) return;
    void AsyncStorage.getItem(draftKey)
      .then((raw) => {
        const d = raw ? (JSON.parse(raw) as StoredDraft) : null;
        if (d && Number(d.step) >= 2) {
          setStoredDraft(d);
          return;
        }
        if (raw) void AsyncStorage.removeItem(draftKey);
        setHydrated(true);
      })
      .catch(() => setHydrated(true));
  }, [slug]);

  useEffect(() => {
    // Saved from step 2 on, so opening "Book Now" and leaving does not leave a draft to offer next time.
    if (!slug || !hydrated || step < 2) return;
    const draft: BookingDraft = {
      idempotencyKey, step, pkg, mode, calendar, date, time, address, city, lat, lng,
      includeSamagri: samagriChosen, includeAlankaram, includeFood, customerCountry, customerTimezone,
      instructions, recurring, recurringCount, selectedDates, doorNumber, landmark, locationSelection, newAddressLabel,
    };
    void AsyncStorage.setItem(`bseva.booking-draft.${slug}`, JSON.stringify(draft));
  }, [slug, hydrated, idempotencyKey, step, pkg, mode, calendar, date, time, address, city, lat, lng, samagriChosen, includeAlankaram, includeFood, customerCountry, customerTimezone, instructions, recurring, recurringCount, selectedDates, doorNumber, landmark, locationSelection, newAddressLabel]);

  const savedLocations = useMemo(() => addressesQ.data || [], [addressesQ.data]);

  const selectedSavedLocation = useMemo(
    () => savedLocations.find((s) => s.id === locationSelection) || null,
    [savedLocations, locationSelection],
  );

  const isNewLocation = locationSelection === "new";
  // The City box is only needed when the address does not supply one (a saved address with a city shows it in its card).
  const showCityField =
    isNewLocation || Boolean(selectedSavedLocation && !String(selectedSavedLocation.city || "").trim());

  const errorFor = (field: Step2Field) => (fieldError?.field === field ? fieldError.message : null);

  function clearFieldError(...fields: Step2Field[]) {
    setFieldError((current) => (current && fields.includes(current.field) ? null : current));
  }

  const trackY = (key: Step2Field | "location") => (e: LayoutChangeEvent) => {
    fieldY.current[key] = e.nativeEvent.layout.y;
  };

  function scrollToField(field: Step2Field) {
    const nested = field !== "date" && field !== "time";
    const y = (nested ? fieldY.current.location ?? 0 : 0) + (fieldY.current[field] ?? 0);
    scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
  }

  /** Shows a step-2 message under its field and scrolls to it, going back to step 2 when it fails at Pay. */
  function focusField(field: Step2Field, message: string) {
    setFieldError({ field, message });
    setError(null);
    if (step !== 2) {
      pendingFocus.current = field;
      setStep(2);
      setTimeout(() => {
        pendingFocus.current = null;
        scrollToField(field);
      }, 150);
      return;
    }
    requestAnimationFrame(() => scrollToField(field));
  }

  function applySavedLocation(id: string) {
    const loc = savedLocations.find((s) => s.id === id);
    if (!loc) return;
    const pin = savedLocationPin(loc);
    setLocationSelection(id);
    setAddress(savedLocationLabel(loc));
    setDoorNumber("");
    setLandmark("");
    // Older addresses were saved without a city: start from the district (the City box stays editable then).
    setCity(String(loc.city || "").trim() || String(loc.district || "").trim());
    setBookingDistrict(String(loc.district || ""));
    setBookingState(String(loc.state || ""));
    setBookingPincode(String(loc.pincode || ""));
    setLat(pin ? pin.lat : null);
    setLng(pin ? pin.lng : null);
  }

  function startNewLocation() {
    setLocationSelection("new");
    setNewAddressLabel("");
    setAddress("");
    setDoorNumber("");
    setLandmark("");
    setCity("");
    setBookingDistrict("");
    setBookingState("");
    setBookingPincode("");
    setLat(null);
    setLng(null);
  }

  function onLocationSelectionChange(id: string) {
    defaultLocationApplied.current = true;
    // A message about the previous address (e.g. "Address must include map location") must not stay on the new one.
    clearFieldError("address", "map", "door", "street", "pin", "city");
    setError(null);
    if (id === "new") startNewLocation();
    else applySavedLocation(id);
  }

  // Pick the starting saved address once, when the list arrives. This ran on every switch to "new", so choosing
  // "Add New Location" snapped back to the first saved address.
  useEffect(() => {
    if (!hydrated || defaultLocationApplied.current || !addressesQ.data) return;
    defaultLocationApplied.current = true;
    if (restoredAddressFromDraft.current || savedLocations.length === 0 || locationSelection !== "new") return;
    // An older address saved without a map pin cannot be booked, so start on one that has a pin (the primary
    // first, then the newest), as the web wizard does; fall back to the first address.
    const ordered = savedLocations.length > 1 ? [savedLocations[0], ...savedLocations.slice(1).reverse()] : savedLocations;
    applySavedLocation((ordered.find((a) => savedLocationPin(a)) ?? savedLocations[0]).id);
  }, [hydrated, addressesQ.data, savedLocations.length, locationSelection]);

  // The chosen saved address is the source of truth for the booking's pin (and city, when it has one). It is read
  // again when the address list refreshes, e.g. after the customer adds the missing pin in Profile → Address.
  useEffect(() => {
    if (!selectedSavedLocation) return;
    const pin = savedLocationPin(selectedSavedLocation);
    if ((pin?.lat ?? null) !== lat || (pin?.lng ?? null) !== lng) {
      setLat(pin ? pin.lat : null);
      setLng(pin ? pin.lng : null);
      setServiceAvailable(null);
    }
    if (pin) clearFieldError("map");
    const savedCity = String(selectedSavedLocation.city || "").trim();
    if (savedCity) setCity(savedCity);
  }, [selectedSavedLocation]);

  const muhurtaNeeded = Boolean(svc?.muhurta_consultation_enabled || svc?.requires_muhurta);
  const leadHours = Number(svc?.booking_lead_hours ?? 48) || 48;
  const deathRelated = Boolean(svc?.death_related) || isDeathRelatedService(svc?.categories || svc?.category);
  const showSamagri = svc?.samagri_available !== false;
  const alankaramPrice = Number(svc?.alankaram_price_paise || quote?.alankaramListPrice || 0);
  const alankaramOffered = !deathRelated && Boolean(svc?.alankaram_available) && alankaramPrice > 0;
  const showAlankaramComingSoon = !deathRelated && !alankaramOffered;
  const showFood = Boolean(svc?.food_available);
  const samagriListPaise = Number(svc?.samagri_price_paise || quote?.samagriListPrice || 0);
  // Premium home pujas include the samagri kit at no extra cost where the puja offers a kit (same rule as the server).
  const premiumIncludesSamagri = mode !== "virtual" && showSamagri && samagriListPaise > 0;
  const samagriInPremium = pkg === "premium" && premiumIncludesSamagri;
  const showSamagriOption = samagriInPremium || samagriKitForSale;
  const hasAddons = showSamagriOption || alankaramOffered || showAlankaramComingSoon || showFood;
  // No button until the puja's list has been reviewed (or when it could not be loaded).
  const samagriList =
    showSamagri && !samagriInPremium && samagriListQ.data?.verified && samagriListQ.data.items?.length
      ? samagriListQ.data
      : null;
  const foodPrice = Number(svc?.food_price_paise || (quote as Quote | null)?.foodListPrice || 0);
  const pujariCount =
    pkg === "premium"
      ? Number(svc?.premium_pujaris_required || svc?.pujaris_required || 2)
      : Number(svc?.standard_pujaris_required || svc?.pujaris_required || 1);
  const durationMinutes = packageDurationMinutes(svc, pkg);
  const durationLine = (key: "standard" | "premium") => {
    const text = formatPujaDuration(lang, packageDurationMinutes(svc, key));
    return text ? `\n${t("services.duration")}: ${text}` : "";
  };
  const cancellationPolicy = (Array.isArray(legalQ.data) ? legalQ.data : []).find((p) => p.slug === "cancellation_policy");

  function restoreDraft(d: StoredDraft) {
    restoredDraft.current = true;
    if (d.idempotencyKey) setIdempotencyKey(d.idempotencyKey);
    // Back where the customer left off, but at most on Review, so the total and the address check are seen again
    // before paying.
    if (d.step) setStep(Math.min(3, Math.max(1, d.step)));
    if (d.pkg === "standard" || d.pkg === "premium") setPkg(d.pkg);
    if (initialMode === "virtual") setMode("virtual");
    else if (d.mode) setMode(d.mode);
    if (d.date) setDate(d.date);
    if (d.time) setTime(d.time);
    if (d.address != null) setAddress(d.address);
    if (d.city != null) setCity(d.city);
    if (d.lat != null) setLat(d.lat);
    if (d.lng != null) setLng(d.lng);
    setIncludeSamagri(Boolean(d.includeSamagri));
    setIncludeAlankaram(Boolean(d.includeAlankaram));
    setIncludeFood(Boolean(d.includeFood));
    if (d.customerCountry) setCustomerCountry(d.customerCountry);
    if (d.customerTimezone) setCustomerTimezone(d.customerTimezone);
    if (d.instructions != null) setInstructions(d.instructions);
    if (d.recurring) setRecurring(d.recurring);
    if (d.recurringCount) setRecurringCount(d.recurringCount);
    if (d.selectedDates) {
      setSelectedDates(d.selectedDates.filter((x) => !isCalendarDayDisabled(new Date(`${x}T12:00:00`), leadHours)));
    }
    if (d.doorNumber != null) setDoorNumber(d.doorNumber);
    if (d.landmark != null) setLandmark(d.landmark);
    if (d.locationSelection) setLocationSelection(d.locationSelection);
    else if (d.addressMode === "saved") setLocationSelection("saved-legacy");
    else if (d.addressMode === "new") setLocationSelection("new");
    if (typeof d.newAddressLabel === "string") setNewAddressLabel(d.newAddressLabel);
    restoredAddressFromDraft.current = Boolean(d.address || d.city || d.doorNumber || d.landmark);
  }

  // Offer the unfinished booking only while its date and time can still be booked; otherwise drop it and start
  // fresh on step 1.
  useEffect(() => {
    if (!storedDraft || !svc) return;
    const d = storedDraft;
    setStoredDraft(null);
    const draftDate = String(d.date || "");
    const draftTime = String(d.time || "").slice(0, 5);
    const stillBookable =
      svc.bookable !== false &&
      /^\d{4}-\d{2}-\d{2}$/.test(draftDate) &&
      /^\d{2}:\d{2}$/.test(draftTime) &&
      !isCalendarDayDisabled(new Date(`${draftDate}T12:00:00`), leadHours) &&
      !isBookingDateTimeBeforeLead(draftDate, draftTime, leadHours);
    const startOver = () => {
      void AsyncStorage.removeItem(draftKey);
      setHydrated(true);
    };
    if (!stillBookable) {
      startOver();
      return;
    }
    Alert.alert(
      t("booking.draftTitle"),
      t("booking.draftBody", { date: formatDisplayDate(draftDate), time: formatSlotTime(draftTime) }),
      [
        { text: t("booking.draftStartOver"), onPress: startOver },
        {
          text: t("common.continue"),
          onPress: () => {
            restoreDraft(d);
            setHydrated(true);
          },
        },
      ],
      { cancelable: false },
    );
  }, [storedDraft, svc?.id]);

  function formatPlusPrice(paise: number) {
    if (paise <= 0) return "—";
    return `+ ${rupees(paise)}`;
  }

  async function downloadSamagriList() {
    if (!svc) return;
    setSamagriBusy(true);
    try {
      await shareServiceSamagriList({ id: String(svc.id), slug: String(svc.slug || slug) });
    } catch {
      Alert.alert(t("mobile.samagriList"), t("web.booking.samagriDownloadFailed"));
    } finally {
      setSamagriBusy(false);
    }
  }

  function requestAddon(kind: "samagri" | "alankaram" | "food", checked: boolean) {
    if (!checked) {
      if (kind === "samagri") setIncludeSamagri(false);
      else if (kind === "alankaram") setIncludeAlankaram(false);
      else setIncludeFood(false);
      return;
    }
    const amount = kind === "food" ? foodPrice : kind === "alankaram" ? alankaramPrice : samagriListPaise;
    const title =
      kind === "food" ? t("booking.addFoodQ") : kind === "alankaram" ? t("booking.addAlankaramQ") : t("booking.addSamagriQ");
    const arranged =
      kind === "food"
        ? t("booking.foodArranged")
        : kind === "alankaram"
          ? t("web.booking.alankaramDescription")
          : t("booking.samagriArranged");
    // A paid add-on is added to the total ("Included · + ₹1,000" read as both free and extra).
    const priceLine =
      amount > 0 ? t("booking.addonAddsToTotal", { amount: rupees(amount) }) : t("booking.includedInTotal");
    Alert.alert(title, `${priceLine}\n\n${arranged}`, [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("common.ok"),
        onPress: () => {
          if (kind === "samagri") setIncludeSamagri(true);
          else if (kind === "alankaram") setIncludeAlankaram(true);
          else setIncludeFood(true);
        },
      },
    ]);
  }

  const availablePackages = customerBookablePackages({
    standard: svc?.standard_price_paise,
    premium: svc?.premium_price_paise,
  });
  const virtualEnabled =
    Boolean((configQ.data as { virtual_puja_enabled?: boolean } | undefined)?.virtual_puja_enabled) &&
    svc?.virtual_available !== false;
  const tzRows = (configQ.data?.customer_timezones as { id: string; label?: string }[] | undefined) || [];
  const timezoneOptions = (tzRows.length ? tzRows : [{ id: "Asia/Kolkata", label: t("booking.timezoneIndia") }]).map((z) => ({
    id: z.id,
    label: z.label || z.id,
  }));
  const startValidQ = useQuery({
    queryKey: ["validate-booking-start", svc?.id, date, time, mode, customerTimezone],
    queryFn: () =>
      apiClient.validateBookingStart({
        service_id: svc!.id,
        booking_date: date,
        start_time: time.slice(0, 5),
        mode,
        timezone: mode === "virtual" ? customerTimezone : undefined,
      }),
    enabled: !!svc && step >= 2 && Boolean(date) && /^\d{2}:\d{2}/.test(time),
  });
  // The puja's clock: India for a puja at home, the customer's own for a virtual one (as on the server).
  const slotTimeZone = mode === "virtual" ? customerTimezone : "Asia/Kolkata";
  const leadBlocked =
    isSlotTooSoon(date, time, leadHours, slotTimeZone) || (startValidQ.isSuccess && startValidQ.data?.valid === false);

  useEffect(() => {
    if (availablePackages.length && !availablePackages.includes(pkg)) {
      setPkg(availablePackages.includes("standard") ? "standard" : availablePackages[0]);
    }
  }, [availablePackages.join(","), pkg]);

  useEffect(() => {
    if (!virtualEnabled && mode === "virtual") setMode("in_person");
  }, [virtualEnabled, mode]);

  function composedAddress() {
    if (selectedSavedLocation) return savedLocationLabel(selectedSavedLocation);
    return composePhysicalServiceAddress({ doorNumber, street: address, landmark });
  }

  // Checked top to bottom, so the message lands on the first field to fix.
  function validateStep2(): boolean {
    if (!date) {
      focusField("date", t("booking.needDate"));
      return false;
    }
    const dateObj = new Date(`${date}T12:00:00`);
    if (isCalendarDayDisabled(dateObj, leadHours)) {
      focusField("date", leadText(leadHours));
      return false;
    }
    if (!time || !/^\d{2}:\d{2}/.test(time)) {
      focusField("time", t("web.muhurta.needTime"));
      return false;
    }
    if (leadBlocked) {
      focusField("time", leadText(leadHours));
      return false;
    }
    if (mode === "in_person") {
      if (isNewLocation) {
        if (!doorNumber.trim()) {
          focusField("door", t("booking.needDoor"));
          return false;
        }
        if (!address.trim()) {
          focusField("street", t("booking.needStreet"));
          return false;
        }
        if (lat == null || lng == null) {
          focusField("pin", t("booking.needPin"));
          return false;
        }
      } else {
        if (!selectedSavedLocation || !composedAddress().trim()) {
          focusField("address", t("booking.needAddress"));
          return false;
        }
        if (lat == null || lng == null) {
          focusField("map", t("booking.savedAddressNoPin"));
          return false;
        }
      }
      if (!city.trim()) {
        focusField("city", t("booking.needCity"));
        return false;
      }
    }
    setFieldError(null);
    setError(null);
    return true;
  }

  // Each step opens at its top: the steps share one ScrollView, which kept the previous step's position (Review
  // opened half-way down). Going back to fix a field scrolls to that field instead.
  useEffect(() => {
    if (pendingFocus.current) return;
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [step]);

  // Only the latest request may set the quote: a slower reply to an earlier one (e.g. before the date was
  // picked) must not replace it, or the screen shows a different total from the one charged.
  const quoteRequest = useRef(0);

  async function loadQuote() {
    if (!svc) return;
    const request = ++quoteRequest.current;
    setError(null);
    try {
      const q = await apiClient.quote({
        service_id: svc.id,
        package_type: pkg,
        city: mode === "virtual" ? undefined : city || undefined,
        booking_date: date,
        include_samagri: includeSamagri,
        include_alankaram: includeAlankaram,
        include_food: includeFood,
        country: mode === "virtual" ? customerCountry : undefined,
        mode,
      });
      if (request === quoteRequest.current) setQuote(q);
    } catch (e: unknown) {
      if (request !== quoteRequest.current) return;
      setError(e instanceof Error ? e.message : t("mobile.quoteFailed"));
    }
  }

  useEffect(() => {
    if (step < 3 || !svc) return;
    const timer = setTimeout(() => void loadQuote(), 250);
    return () => clearTimeout(timer);
  }, [step, svc?.id, pkg, mode, city, date, includeSamagri, includeAlankaram, includeFood, customerCountry]);

  async function checkPhysicalAvailability() {
    if (mode !== "in_person" || lat == null || lng == null || !svc) {
      setServiceAvailable(null);
      return true;
    }
    try {
      const result = await apiClient.serviceAvailability(lat, lng, String(svc.id));
      setServiceAvailable(result.service_available);
      setUnavailableMessage(result.message || null);
      return result.service_available;
    } catch (e: unknown) {
      // A failed check (slow network, timeout) is "unknown", not "unavailable": marking it false greyed out
      // Payment until the customer went Back and Next again. Pay re-checks, and the server enforces the area anyway.
      setServiceAvailable(null);
      setError(e instanceof Error ? e.message : t("web.availability.errorBody"));
      return true;
    }
  }

  // A booking reopened from its saved draft jumps straight to step 3/4 without passing step 2's "Next", so the
  // area check never ran and Payment looked available until the server refused it at "Pay & Book". Check once per
  // service + location whenever we are past step 2 without a result.
  const areaCheckedKey = useRef<string | null>(null);
  useEffect(() => {
    if (step < 3 || mode !== "in_person" || lat == null || lng == null || !svc || serviceAvailable !== null) return;
    const key = `${svc.id}:${lat}:${lng}`;
    if (areaCheckedKey.current === key) return;
    areaCheckedKey.current = key;
    void checkPhysicalAvailability();
  }, [step, mode, lat, lng, svc?.id, serviceAvailable]);

  async function submit() {
    if (!svc) return;
    // Re-check right before paying when the earlier check could not finish (same as web, which checks at submit).
    const areaOk = mode === "in_person" && serviceAvailable === null ? await checkPhysicalAvailability() : serviceAvailable !== false;
    // The "not available at this address" banner above Pay explains it (a second copy here repeated it).
    if (mode === "in_person" && !areaOk) return;
    if (svc && Boolean(svc.requires_muhurta) && !muhurtaReceipt) {
      setError(t("web.muhurta.needDate"));
      return;
    }
    if (!validateStep2()) return;
    if (!time || !/^\d{2}:\d{2}/.test(time)) {
      setError(t("web.muhurta.needTime"));
      return;
    }
    const dateObj = new Date(`${date}T${time.length === 5 ? `${time}:00` : time}`);
    // The date field is on step 2: a start that is now too soon sends the customer back there, to the message.
    if (isCalendarDayDisabled(dateObj, leadHours)) {
      focusField("date", leadText(leadHours));
      return;
    }
    try {
      const leadCheck = await apiClient.validateBookingStart({
        service_id: svc.id,
        booking_date: date,
        start_time: time.slice(0, 5),
        mode,
        timezone: mode === "virtual" ? customerTimezone : undefined,
      });
      if (!leadCheck.valid) {
        focusField("date", leadText(leadHours));
        return;
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : t("mobile.bookingFailed"));
      return;
    }
    if (!terms) {
      setError(t("mobile.acceptTerms"));
      return;
    }
    if (mode === "virtual") {
      try {
        const pre = await apiClient.virtualPrecheck({});
        if (pre.blocked) {
          setError(pre.message || t("mobile.virtualUnavailable"));
          return;
        }
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : t("mobile.virtualUnavailable"));
        return;
      }
    }
    setPending(true);
    setError(null);
    try {
      if (mode === "in_person" && isNewLocation) {
        const profile = (await apiClient.getCustomerProfile().catch(() => ({}))) as Record<string, unknown>;
        const locationLabel = `${composedAddress()}${city ? `, ${city}` : ""}`;
        const resolvedCity = city.trim() || String(profile.city || "").trim();
        await apiClient.createCustomerAddress({
          label: newAddressLabel.trim() || null,
          ...savedAddressLines(doorNumber, address),
          city: resolvedCity,
          district: bookingDistrict.trim() || String(profile.district || "").trim() || resolvedCity,
          state: bookingState.trim() || String(profile.state || "").trim() || resolvedCity,
          pincode: bookingPincode.trim() || String(profile.pincode || "").trim() || undefined,
          country: String(profile.country || "India"),
          location_label: locationLabel,
          latitude: lat,
          longitude: lng,
        });
      }
      const created = await apiClient.createBooking(
        {
          ...buildCreateBookingPayload({
          service_id: svc.id,
          package_type: pkg,
          mode,
          booking_date: date,
          start_time: time,
          physicalAddress: composedAddress(),
          city,
          latitude: lat,
          longitude: lng,
          special_instructions: instructions || undefined,
          include_samagri: includeSamagri,
          include_alankaram: includeAlankaram,
          include_food: includeFood,
          recurring,
          recurring_count: Number(recurringCount) || undefined,
          selected_dates: selectedDates,
          customer_country: customerCountry,
          customer_timezone: customerTimezone,
          idempotency_key: idempotencyKey,
          }),
          payment_method: method === "cashfree" ? "cashfree" : undefined,
        },
        idempotencyKey
      );
      await AsyncStorage.removeItem(`bseva.booking-draft.${slug}`);
      const out = created as { id: string; payment_required?: boolean; payment?: import("@bseva/api-client").CheckoutSession };
      if (out.payment_required && out.payment) {
        // Not confirmed yet: the payment screen shows the server-verified result once the customer returns.
        router.replace(`/customer/payment/${out.id}`);
        await openHostedCheckout(out.id, out.payment);
        return;
      }
      router.replace(`/customer/booking/${out.id}`);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : t("mobile.bookingFailed"));
    } finally {
      setPending(false);
    }
  }

  if (serviceQ.isLoading) {
    return (
      <Screen>
        <ScreenHeader title={t("mobile.book")} back />
        <LoadingBlock />
      </Screen>
    );
  }
  if (!svc) {
    return (
      <Screen>
        <ScreenHeader title={t("mobile.book")} back />
        <View style={{ padding: 16 }}>
          <ErrorBanner message={serviceQ.error instanceof Error ? serviceQ.error.message : t("mobile.serviceNotFound")} />
        </View>
      </Screen>
    );
  }

  if (svc.bookable === false) {
    return (
      <Screen>
        <ScreenHeader title={<PujaTitle name={svc.name} onDark numberOfLines={1} />} back />
        <View style={{ padding: 16, gap: 12 }}>
          <AppText variant="h3">{t("web.book.notOpen")}</AppText>
          <AppText>{t("web.book.notOpenBody")}</AppText>
          <PrimaryButton title={t("web.book.browseServices")} onPress={() => router.replace("/customer/services")} />
        </View>
      </Screen>
    );
  }

  const balance = walletQ.data?.wallet?.balance_paise ?? walletQ.data?.balance_paise ?? 0;

  return (
    <Screen>
      <ScreenHeader title={<PujaTitle name={svc.name} onDark numberOfLines={1} />} back />
      <ScrollView ref={scrollRef} contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 48 }} keyboardShouldPersistTaps="always">
        <AppText variant="small">{t("mobile.stepOf", { step, total: 4 })}</AppText>
        {/* On Payment the message sits next to the Pay button instead, where the customer is when it appears. */}
        {step !== 4 ? <ErrorBanner message={error} /> : null}
        {step === 1 ? (
          <>
            <AppText variant="h3">{t("mobile.packageMode")}</AppText>
            <AppText variant="small" style={{ fontWeight: "700", marginTop: 4 }}>{t("booking.package")}</AppText>
            {availablePackages.includes("standard") ? (
              <OptionCard
                selected={pkg === "standard"}
                onPress={() => setPkg("standard")}
                title={t("booking.standard")}
                subtitle={
                  t("booking.pujarisIncluded", { count: Number(svc.standard_pujaris_required || svc.pujaris_required || 1) }) +
                  durationLine("standard")
                }
                right={svc.standard_price_paise ? rupees(svc.standard_price_paise) : undefined}
              />
            ) : null}
            {availablePackages.includes("premium") ? (
              <OptionCard
                selected={pkg === "premium"}
                onPress={() => setPkg("premium")}
                title={t("booking.premium")}
                subtitle={
                  t("booking.pujarisIncluded", { count: Number(svc.premium_pujaris_required || svc.pujaris_required || 2) }) +
                  durationLine("premium") +
                  (premiumIncludesSamagri ? `\n${t("booking.premiumDescWithSamagri")}` : "")
                }
                right={rupees(svc.premium_price_paise)}
              />
            ) : null}
            <AppText variant="small" style={{ fontWeight: "700", marginTop: 8 }}>{t("booking.mode")}</AppText>
            <OptionCard
              selected={mode === "in_person"}
              onPress={() => setMode("in_person")}
              icon="home-outline"
              title={t("mobile.inPerson")}
              subtitle={t("mobile.mode.inPersonDesc")}
            />
            {virtualEnabled ? (
              <OptionCard
                selected={mode === "virtual"}
                onPress={() => setMode("virtual")}
                icon="videocam-outline"
                title={t("mobile.virtual")}
                subtitle={t("mobile.mode.virtualDesc")}
              />
            ) : null}
            <View style={{ marginTop: 8 }}>
              <PrimaryButton title={t("mobile.next")} onPress={() => { setServiceAvailable(null); setStep(2); }} />
            </View>
          </>
        ) : null}
        {step === 2 ? (
          <>
            {panchang.data ? (
              <AppText variant="small" color={colors.mutedForeground}>
                {t("calendar.tithi")} {String(panchang.data.tithi || "—")} · {t("calendar.nakshatra")} {String(panchang.data.nakshatra || "—")} · {t("calendar.rahuKalam")} {String(panchang.data.rahukaalam || "—")}
              </AppText>
            ) : null}
            <DateTimeSlots
              date={date}
              time={time}
              onDateChange={(iso) => {
                setDate(iso);
                clearFieldError("date", "time");
              }}
              onTimeChange={(hm) => {
                setTime(hm);
                clearFieldError("time");
              }}
              leadHours={leadHours}
              timeZone={slotTimeZone}
              durationMinutes={durationMinutes}
              dateHint={leadText(leadHours)}
              dateError={errorFor("date")}
              timeError={errorFor("time")}
              onDateLayout={trackY("date")}
              onTimeLayout={trackY("time")}
            />
            {mode === "virtual" ? (
              <>
                <AppText variant="small">{t("booking.yourCountry")}</AppText>
                <ChoiceChips
                  options={VIRTUAL_COUNTRIES.map((c) => ({ id: c.id, label: t(`web.country.${c.id}`) === `web.country.${c.id}` ? c.label : t(`web.country.${c.id}`) }))}
                  value={customerCountry}
                  onChange={(v) => setCustomerCountry(String(v))}
                />
                <AppText variant="small">{t("booking.yourTimezone")}</AppText>
                <ChoiceChips options={timezoneOptions} value={customerTimezone} onChange={(v) => setCustomerTimezone(String(v))} />
                <AppText variant="small" color={colors.mutedForeground}>
                  {t("booking.timezoneVirtualHint")}
                </AppText>
              </>
            ) : (
              <View style={{ gap: 12 }} onLayout={trackY("location")}>
                <View style={{ gap: 6 }} onLayout={trackY("address")}>
                  {addressesQ.isLoading ? (
                    <AppText variant="small" color={colors.mutedForeground}>{t("booking.loadingSavedAddress")}</AppText>
                  ) : (
                    <SelectField
                      label={t("booking.selectLocation")}
                      placeholder={t("booking.selectLocation")}
                      value={locationSelection}
                      options={[
                        { id: "new", label: t("booking.addNewLocation") },
                        ...savedLocations.map((loc) => {
                          const text = savedLocationLabel(loc);
                          return {
                            id: loc.id,
                            label: text.length > 80 ? `${text.slice(0, 80)}…` : text,
                            subtitle: loc.city || undefined,
                          };
                        }),
                      ]}
                      onChange={onLocationSelectionChange}
                    />
                  )}
                  {errorFor("address") ? <AppText variant="small" color={colors.destructive}>{errorFor("address")}</AppText> : null}
                </View>
                {!isNewLocation && selectedSavedLocation ? (
                  <View onLayout={trackY("map")}>
                    <Card style={{ gap: 4, borderColor: errorFor("map") ? colors.destructive : colors.border }}>
                      {selectedSavedLocation.label ? (
                        <AppText style={{ fontWeight: "700" }}>{selectedSavedLocation.label}</AppText>
                      ) : null}
                      {savedAddressDetail(selectedSavedLocation) ? (
                        <AppText>{savedAddressDetail(selectedSavedLocation)}</AppText>
                      ) : null}
                      {selectedSavedLocation.city ? (
                        <AppText variant="small" color={colors.mutedForeground}>
                          {t("web.booking.cityValue", { city: selectedSavedLocation.city })}
                        </AppText>
                      ) : null}
                      {lat != null && lng != null ? (
                        <AppText variant="small" color={colors.mutedForeground}>
                          {t("web.booking.assignedPujariLocation")} · GPS {lat.toFixed(4)}, {lng.toFixed(4)}
                        </AppText>
                      ) : (
                        // Older addresses were saved without a map pin, which booking needs. Say how to fix it here:
                        // add the pin in Profile → Address (picked up on return), or use another address.
                        <View style={{ gap: 8, marginTop: 6 }}>
                          <AppText variant="small" color={errorFor("map") ? colors.destructive : colors.foreground}>
                            {t("booking.savedAddressNoPin")}
                          </AppText>
                          <PrimaryButton
                            title={t("address.editAddress")}
                            variant="outline"
                            icon="location-outline"
                            onPress={() => router.push("/customer/profile?tab=address")}
                          />
                          <PrimaryButton
                            title={t("booking.addNewLocation")}
                            variant="ghost"
                            onPress={() => onLocationSelectionChange("new")}
                          />
                        </View>
                      )}
                    </Card>
                  </View>
                ) : isNewLocation ? (
                  <>
                    <AppText variant="small" color={colors.mutedForeground}>{t("web.booking.newAddress")}</AppText>
                    <Field
                      label={t("address.shortName")}
                      value={newAddressLabel}
                      onChangeText={setNewAddressLabel}
                      placeholder={t("address.labelPlaceholder")}
                    />
                    <View onLayout={trackY("door")}>
                      <Field
                        label={t("booking.doorNumber")}
                        value={doorNumber}
                        onChangeText={(v) => {
                          setDoorNumber(v);
                          clearFieldError("door");
                        }}
                        error={errorFor("door")}
                      />
                    </View>
                    <View onLayout={trackY("street")}>
                      <Field
                        label={t("booking.streetPh")}
                        value={address}
                        onChangeText={(v) => {
                          setAddress(v);
                          clearFieldError("street");
                        }}
                        placeholder={t("booking.streetPh")}
                        error={errorFor("street")}
                      />
                    </View>
                    <Field label={t("web.booking.landmarkOptional")} value={landmark} onChangeText={setLandmark} placeholder={t("booking.landmarkPh")} />
                    <View onLayout={trackY("pin")} style={{ gap: 6 }}>
                      <BookingMapLocation
                        latitude={lat}
                        longitude={lng}
                        onCoordinatesChange={(la, ln) => {
                          setLat(la);
                          setLng(ln);
                          clearFieldError("pin");
                        }}
                        onReverseGeocoded={(parts) => {
                          if (parts.door && !doorNumber.trim()) {
                            setDoorNumber(parts.door);
                            clearFieldError("door");
                          }
                          if (parts.street && !address.trim()) {
                            setAddress(parts.street);
                            clearFieldError("street");
                          }
                          if (parts.city && !city.trim()) {
                            setCity(parts.city);
                            clearFieldError("city");
                          }
                          const geo = parts as { district?: string; state?: string; pincode?: string };
                          if (geo.district && !bookingDistrict.trim()) setBookingDistrict(geo.district);
                          if (geo.state && !bookingState.trim()) setBookingState(geo.state);
                          if (geo.pincode && !bookingPincode.trim()) setBookingPincode(geo.pincode);
                        }}
                      />
                      {errorFor("pin") ? <AppText variant="small" color={colors.destructive}>{errorFor("pin")}</AppText> : null}
                    </View>
                  </>
                ) : null}
                {showCityField ? (
                  <View onLayout={trackY("city")}>
                    <Field
                      label={t("address.city")}
                      value={city}
                      onChangeText={(v) => {
                        setCity(v);
                        clearFieldError("city");
                      }}
                      placeholder={t("address.city")}
                      error={errorFor("city")}
                    />
                  </View>
                ) : null}
              </View>
            )}
            <AppText variant="small">{t("mobile.recurring")}</AppText>
            <ChoiceChips
              options={[
                { id: "none", label: t("booking.recurring.none") },
                { id: "weekly", label: t("booking.recurring.weekly") },
                { id: "monthly", label: t("booking.recurring.monthly") },
                { id: "selected_dates", label: t("booking.recurring.selected") },
              ]}
              value={recurring}
              onChange={(v) => setRecurring(String(v))}
            />
            {recurring !== "none" && recurring !== "selected_dates" ? (
              <Field label={t("mobile.repeatCount")} value={recurringCount} onChangeText={setRecurringCount} keyboardType="number-pad" />
            ) : null}
            {recurring === "selected_dates" ? (
              <>
                <DatePickerField
                  value={date}
                  leadHours={leadHours}
                  label={t("booking.recurring.addDates")}
                  onChange={(iso) => {
                    setSelectedDates((prev) => (prev.includes(iso) ? prev : [...prev, iso].sort()));
                  }}
                />
                {selectedDates.map((d) => (
                  <Pressable key={d} onPress={() => setSelectedDates((prev) => prev.filter((x) => x !== d))}>
                    <AppText>{d}  ×</AppText>
                  </Pressable>
                ))}
              </>
            ) : null}
            {muhurtaNeeded ? (
              <MuhurtaConsultation
                serviceId={svc.id}
                serviceName={svc.name}
                requiresMuhurtham={Boolean(svc.requires_muhurta)}
                feePaise={Number(svc.muhurta_fee_paise || 0)}
                defaultDate={date || defaultBookingSlot(leadHours).date}
                defaultTime={time || "10:00"}
                receipt={muhurtaReceipt}
                onBooked={setMuhurtaReceipt}
              />
            ) : null}
            <Field
              label={t("mobile.specialInstructions")}
              value={instructions}
              onChangeText={setInstructions}
              multiline
              numberOfLines={6}
            />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <View style={{ flex: 1 }}>
                <PrimaryButton title={t("mobile.back")} variant="outline" onPress={() => setStep(1)} />
              </View>
              <View style={{ flex: 1 }}>
                <PrimaryButton
                  title={t("mobile.next")}
                  loading={startValidQ.isFetching}
                  // Lighter until a date and time are chosen; tapping it still says what is missing.
                  faded={!date || !time}
                  onPress={async () => {
                    if (!validateStep2()) return;
                    await checkPhysicalAvailability();
                    await loadQuote();
                    setStep(3);
                  }}
                />
              </View>
            </View>
          </>
        ) : null}
        {step === 3 ? (
          <>
            {serviceAvailable === false && mode === "in_person" ? (
              <Card style={{ gap: 8, borderColor: colors.warning }}>
                <AppText variant="h3">
                  {unavailableMessage ||
                    String(configQ.data?.service_area_unavailable_heading || t("web.availability.bookingUnavailable"))}
                </AppText>
                {unavailableMessage ? null : (
                  <AppText color={colors.mutedForeground}>
                    {String(configQ.data?.service_area_unavailable_description || t("errors.serviceAreaUnavailable"))}
                  </AppText>
                )}
                {svc.virtual_available && configQ.data?.virtual_puja_enabled ? (
                  <PrimaryButton
                    title={t("web.availability.bookVirtual")}
                    onPress={() => { setMode("virtual"); setServiceAvailable(null); setStep(2); }}
                  />
                ) : null}
                <PrimaryButton
                  title={t("web.booking.connectAdmin")}
                  variant="outline"
                  onPress={() => router.push("/customer/support/new" as never)}
                />
              </Card>
            ) : null}
            <AppText variant="h3">{t("booking.review")}</AppText>
            <Card style={{ gap: 6 }}>
              <AppText>
                {pkg === "premium" ? t("booking.premium") : t("booking.standard")}
                {" · "}
                {mode === "virtual" ? t("booking.virtual") : t("booking.physical")}
              </AppText>
              <AppText variant="small" color={colors.mutedForeground}>
                {t("booking.pujarisIncluded", { count: pujariCount })}
              </AppText>
              <AppText variant="small">
                {t("booking.reviewDate")} {formatDisplayDate(date)} {formatSlotTime(time)}
                {mode === "virtual" ? ` (${customerTimezone})` : ""}
              </AppText>
              {durationMinutes > 0 ? (
                <AppText variant="small">
                  {t("services.duration")} {formatPujaDuration(lang, durationMinutes)}
                </AppText>
              ) : null}
              {mode === "virtual" ? (
                <AppText variant="small">
                  {t("booking.reviewCountryTimezone")} {t(`web.country.${customerCountry}`)} · {customerTimezone}
                </AppText>
              ) : (
                <AppText variant="small">
                  {t("booking.reviewLocation")} {composedAddress()}
                  {city ? `, ${city}` : ""}
                </AppText>
              )}
              <AppText variant="small" color={colors.mutedForeground}>{t("booking.pujariSharedLater")}</AppText>
              <View
                style={{
                  marginTop: 4,
                  padding: 10,
                  borderRadius: 8,
                  backgroundColor: colors.primary + "12",
                  borderWidth: 1,
                  borderColor: colors.primary,
                  gap: 4,
                }}
              >
                <AppText variant="small">
                  {cancellationPolicy?.title || t("booking.cancellationPolicy")}{" "}
                  (<InlineLink label={t("mobile.readFullPolicy")} href="/legal/cancellation_policy" />)
                </AppText>
                {(cancellationPolicy?.points || []).map((p, i) => (
                  <AppText key={`${p.title || i}`} variant="small" color={colors.mutedForeground}>
                    {p.title ? `${p.title}: ` : ""}
                    {refundPointBody(p.body)}
                  </AppText>
                ))}
                <AppText variant="small">
                  {t(refundDestinationKey(!walletEnabled ? "cashfree" : !onlineEnabled ? "wallet" : payMethod ?? "either"))}
                </AppText>
              </View>
            </Card>
            {samagriList ? (
              <Card style={{ gap: 10 }}>
                <AppText>{t("mobile.samagriList")}</AppText>
                <AppText variant="small" color={colors.mutedForeground}>{t("booking.samagriListNote")}</AppText>
                <PrimaryButton
                  title={t("web.booking.downloadSamagri")}
                  variant="outline"
                  loading={samagriBusy}
                  disabled={samagriBusy}
                  onPress={() => void downloadSamagriList()}
                />
              </Card>
            ) : null}
            {hasAddons ? (
            <Card style={{ gap: 10 }}>
              <AppText>
                {!showSamagriOption
                  ? t("booking.optionalAddons")
                  : alankaramOffered || showAlankaramComingSoon
                  ? t("booking.samagriAlankaramOptional")
                  : t("booking.samagriOptional")}
              </AppText>
              <AppText variant="small" color={colors.mutedForeground}>{t("web.booking.addonsDescription")}</AppText>
              {samagriInPremium ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: 2,
                    borderColor: colors.primary,
                    backgroundColor: colors.primary + "18",
                  }}
                >
                  <View style={{ flex: 1, gap: 4 }}>
                    <AppText>{t("booking.samagri")}</AppText>
                    <AppText variant="small" color={colors.mutedForeground}>
                      {t("booking.samagriIncludedInPremiumNote")}
                    </AppText>
                  </View>
                  <AppText color={colors.primary} style={{ fontWeight: "700" }}>
                    {t("booking.samagriIncludedInPremium")}
                  </AppText>
                </View>
              ) : null}
              {samagriKitForSale && !samagriInPremium ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: includeSamagri ? 2 : 1,
                    borderColor: includeSamagri ? colors.primary : colors.border,
                    backgroundColor: includeSamagri ? colors.primary + "18" : colors.background,
                  }}
                >
                  <View style={{ flex: 1, gap: 4 }}>
                    <AppText>{t("booking.samagri")}</AppText>
                    <AppText variant="small" color={colors.mutedForeground}>
                      {t("web.booking.samagriArrangedShort")}
                    </AppText>
                    {includeSamagri ? (
                      <AppText variant="small" color={colors.mutedForeground}>{t("booking.includedInTotal")}</AppText>
                    ) : null}
                  </View>
                  <View style={{ alignItems: "flex-end", gap: 8 }}>
                    <AppText color={includeSamagri ? colors.primary : colors.foreground}>
                      {formatPlusPrice(samagriListPaise)}
                    </AppText>
                    <Switch value={includeSamagri} onValueChange={(v) => requestAddon("samagri", v)} />
                  </View>
                </View>
              ) : null}
              {alankaramOffered ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: includeAlankaram ? 2 : 1,
                    borderColor: includeAlankaram ? colors.primary : colors.border,
                  }}
                >
                  <View style={{ flex: 1, gap: 4 }}>
                    <AppText>{t("booking.alankaram")}</AppText>
                    <AppText variant="small" color={colors.mutedForeground}>
                      {t("web.booking.alankaramDescription")}
                    </AppText>
                  </View>
                  <View style={{ alignItems: "flex-end", gap: 8 }}>
                    <AppText>{formatPlusPrice(alankaramPrice)}</AppText>
                    <Switch value={includeAlankaram} onValueChange={(v) => requestAddon("alankaram", v)} />
                  </View>
                </View>
              ) : null}
              {showAlankaramComingSoon ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderStyle: "dashed",
                    borderColor: colors.border,
                    opacity: 0.7,
                  }}
                >
                  <View style={{ flex: 1, gap: 4 }}>
                    <AppText color={colors.mutedForeground}>{t("booking.alankaram")}</AppText>
                    <AppText variant="small" color={colors.mutedForeground}>
                      {t("web.booking.alankaramComingSoon")}
                    </AppText>
                  </View>
                  <View style={{ alignItems: "flex-end", gap: 8 }}>
                    <AppText variant="small" color={colors.mutedForeground} style={{ fontWeight: "700" }}>
                      {t("common.comingSoon")}
                    </AppText>
                    <Switch value={false} disabled />
                  </View>
                </View>
              ) : null}
              {showFood ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: includeFood ? 2 : 1,
                    borderColor: includeFood ? colors.primary : colors.border,
                  }}
                >
                  <View style={{ flex: 1, gap: 4 }}>
                    <AppText>{t("booking.food")}</AppText>
                    <AppText variant="small" color={colors.mutedForeground}>
                      {t("web.booking.foodDescription")}
                    </AppText>
                  </View>
                  <View style={{ alignItems: "flex-end", gap: 8 }}>
                    <AppText color={colors.primary}>{formatPlusPrice(foodPrice)}</AppText>
                    <Switch value={includeFood} onValueChange={(v) => requestAddon("food", v)} />
                  </View>
                </View>
              ) : null}
            </Card>
            ) : null}
            {quote ? (
              <Card style={{ gap: 6 }}>
                <AppText variant="small" color={colors.mutedForeground}>
                  {t("booking.pujarisIncluded", { count: pujariCount })}
                </AppText>
                <AppText>{t("booking.service")} ({pkg === "premium" ? t("booking.premium") : t("booking.standard")}) {rupees(Number(quote.basePrice))}</AppText>
                {samagriInPremium ? (
                  <AppText>
                    {t("booking.samagri")} · {t("booking.samagriIncludedInPremium")}
                  </AppText>
                ) : includeSamagri && Number(quote.samagri) ? (
                  <AppText>{t("booking.samagri")} {rupees(Number(quote.samagri))}</AppText>
                ) : null}
                {includeAlankaram && Number(quote.alankaram) ? <AppText>{t("booking.alankaram")} {rupees(Number(quote.alankaram))}</AppText> : null}
                {includeFood && Number(quote.foodPrasadam) ? <AppText>{t("booking.food")} {rupees(Number(quote.foodPrasadam))}</AppText> : null}
                {Number(quote.peakFee) ? <AppText>{t("booking.peakFee")} {rupees(Number(quote.peakFee))}</AppText> : null}
                {Number(quote.discount) ? <AppText>{t("booking.coupon")} {rupees(Number(quote.discount))}</AppText> : null}
                {Number(quote.subtotal) ? <AppText>{t("booking.subtotal")} {rupees(Number(quote.subtotal))}</AppText> : null}
                {Number(quote.customerPlatformFee) ? <AppText>Platform Fee {rupees(Number(quote.customerPlatformFee))}</AppText> : null}
                {Number(quote.gatewayFee) ? <AppText>{quote.gatewayName} Transaction Fee {rupees(Number(quote.gatewayFee))}</AppText> : null}
                <AppText>
                  {t("booking.gst")}
                  {quote.gstPercent ? ` (${quote.gstPercent}%)` : ""} {rupees(Number(quote.gstAmount))}
                </AppText>
                <AppText variant="h3" color={colors.primary}>{t("booking.total")} {rupees(Number(quote.totalAmount))}</AppText>
              </Card>
            ) : null}
            {serviceAvailable === false && mode === "in_person" ? (
              // Payment is off for this address: say why right here, where the customer taps it (the banner with the
              // options is at the top of the page, out of sight).
              <View style={{ gap: 8, padding: 12, borderRadius: 10, backgroundColor: colors.destructive + "18" }}>
                <AppText variant="small" color={colors.destructive}>{t("booking.paymentBlockedArea")}</AppText>
                <Pressable
                  accessibilityRole="button"
                  hitSlop={8}
                  onPress={() => scrollRef.current?.scrollTo({ y: 0, animated: true })}
                  style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
                >
                  <Ionicons name="arrow-up-circle-outline" size={18} color={colors.primary} />
                  <AppText variant="small" color={colors.primary} style={{ fontWeight: "700" }}>{t("booking.seeOptions")}</AppText>
                </Pressable>
              </View>
            ) : null}
            <PrimaryButton title={t("mobile.back")} variant="outline" onPress={() => setStep(2)} />
            <PrimaryButton title={t("booking.payment")} disabled={serviceAvailable === false && mode === "in_person"} onPress={() => setStep(4)} />
          </>
        ) : null}
        {step === 4 ? (
          <>
            {onlineEnabled && walletEnabled ? (
              <Card style={{ gap: 8 }}>
                <AppText variant="small">{t("pay.method")}</AppText>
                <OptionCard
                  selected={method === "cashfree"}
                  onPress={() => setPayMethod("cashfree")}
                  title={t("pay.online")}
                  subtitle={t("pay.onlineHint")}
                />
                <OptionCard selected={method === "wallet"} onPress={() => setPayMethod("wallet")} title={t("pay.wallet")} />
              </Card>
            ) : null}
            {method === "wallet" ? (
              <Card>
                <AppText variant="small">{t("mobile.walletBalance")}</AppText>
                <AppText variant="h2" color={colors.primary}>{rupees(Number(balance))}</AppText>
                <AppText variant="small" color={colors.mutedForeground}>
                  {t("mobile.walletBookingHelp")} {t("pay.refundToWallet")}
                </AppText>
              </Card>
            ) : (
              <AppText variant="small" color={colors.mutedForeground}>{t("pay.refundToOriginal")}</AppText>
            )}
            {quote ? (
              <Card style={{ gap: 6 }}>
                <AppText>{t("booking.service")} ({pkg === "premium" ? t("booking.premium") : t("booking.standard")}) {rupees(Number(quote.basePrice))}</AppText>
                {samagriInPremium ? (
                  <AppText>
                    {t("booking.samagri")} · {t("booking.samagriIncludedInPremium")}
                  </AppText>
                ) : includeSamagri && Number(quote.samagri) ? (
                  <AppText>{t("booking.samagri")} {rupees(Number(quote.samagri))}</AppText>
                ) : null}
                {includeAlankaram && Number(quote.alankaram) ? <AppText>{t("booking.alankaram")} {rupees(Number(quote.alankaram))}</AppText> : null}
                {includeFood && Number(quote.foodPrasadam) ? <AppText>{t("booking.food")} {rupees(Number(quote.foodPrasadam))}</AppText> : null}
                {Number(quote.peakFee) ? <AppText>{t("booking.peakFee")} {rupees(Number(quote.peakFee))}</AppText> : null}
                {Number(quote.subtotal) ? <AppText>{t("booking.subtotal")} {rupees(Number(quote.subtotal))}</AppText> : null}
                {Number(quote.customerPlatformFee) ? <AppText>Platform Fee {rupees(Number(quote.customerPlatformFee))}</AppText> : null}
                {Number(quote.gatewayFee) ? <AppText>{quote.gatewayName} Transaction Fee {rupees(Number(quote.gatewayFee))}</AppText> : null}
                <AppText>
                  {t("booking.gst")}
                  {quote.gstPercent ? ` (${quote.gstPercent}%)` : ""} {rupees(Number(quote.gstAmount))}
                </AppText>
                <AppText variant="h3" color={colors.primary}>{t("booking.total")} {rupees(Number(quote.totalAmount))}</AppText>
              </Card>
            ) : null}
            <LegalAcceptRow
              accepted={terms}
              onAcceptedChange={setTerms}
              termsSlug="booking_terms"
              cancellationSlug="cancellation_policy"
            />
            {serviceAvailable === false && mode === "in_person" ? (
              <ErrorBanner message={unavailableMessage || t("web.availability.bookingUnavailable")} />
            ) : null}
            <ErrorBanner message={error} />
            <PrimaryButton title={t("mobile.back")} variant="outline" onPress={() => setStep(3)} />
            <PrimaryButton
              title={pending ? t("mobile.booking") : method === "cashfree" ? t("pay.payNow") : t("mobile.payBook")}
              loading={pending}
              disabled={serviceAvailable === false && mode === "in_person"}
              onPress={submit}
            />
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

/** Radio-style option card for choices (package, mode). Selected: orange border and tint. */
function OptionCard({
  selected,
  onPress,
  title,
  subtitle,
  right,
  icon,
}: {
  selected: boolean;
  onPress: () => void;
  title: string;
  subtitle?: string;
  right?: string;
  icon?: keyof typeof Ionicons.glyphMap;
}) {
  const { colors } = useAppTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingVertical: 14,
        paddingHorizontal: 14,
        borderRadius: 14,
        borderWidth: selected ? 2 : 1,
        borderColor: selected ? colors.primary : colors.border,
        backgroundColor: selected ? "rgba(255,122,0,0.08)" : colors.card,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 11,
          borderWidth: 2,
          borderColor: selected ? colors.primary : colors.border,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {selected ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary }} /> : null}
      </View>
      {icon ? (
        <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.secondary, alignItems: "center", justifyContent: "center" }}>
          <Ionicons name={icon} size={18} color={colors.primary} />
        </View>
      ) : null}
      <View style={{ flex: 1, gap: 2 }}>
        <AppText style={{ fontWeight: "700", fontSize: 16 }}>{title}</AppText>
        {subtitle ? <AppText variant="small" style={{ opacity: 0.75 }}>{subtitle}</AppText> : null}
      </View>
      {right ? <AppText style={{ fontWeight: "800", fontSize: 16, color: colors.primary }}>{right}</AppText> : null}
    </Pressable>
  );
}
