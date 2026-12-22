import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import DateTimeSlots from "@/components/DateTimeSlots";
import { PujaTitle } from "@/components/PujaTitle";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CalendarIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  LogIn,
  MapPin,
} from "lucide-react";
import { format } from "date-fns";
import { formatDisplayDate } from "@/lib/formatDate";
import { cn } from "@/lib/utils";
import { formatPujaDuration, packageDurationMinutes } from "@bseva/locales";
import { api, rupees } from "@/lib/api";
import { openCashfreeCheckout, paymentConfig, type CheckoutSession } from "@/lib/cashfreeCheckout";
import type { CustomerAddress } from "@bseva/types";
import { formatAddressLines } from "@bseva/validation";
import { MapLocationPicker, type AddressValue } from "@/components/AddressFields";
import { toast } from "sonner";
import { useLocation } from "wouter";
import { goBackOr } from "@/lib/browserActions";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/_core/hooks/useAuth";
import { getLoginUrl } from "@/const";
import { useI18n } from "@/i18n/I18nProvider";
import { policyBySlug, useLegalPolicies } from "@/hooks/useLegalPolicies";
import { usePublicConfig } from "@/hooks/usePublicConfig";
import { friendlyBookingError, isServiceAreaUnavailableError, COMING_SOON_TITLE, COMING_SOON_BODY } from "@/lib/serviceAvailabilityMessages";
import { useServiceAvailability } from "@/lib/ServiceAvailabilityContext";
import { addressPin, bookingAddressPins } from "@/lib/bookingAddress";
import { isDeathRelatedService } from "@/lib/serviceCategories";
import { downloadSamagriListForService } from "@/lib/downloadSamagriList";
import type { PreparationView } from "@/components/PreparationChecklist";
import {
  bookingLeadText,
  isCalendarDayDisabled,
} from "@/lib/bookingLeadTime";
import {
  DRAFT_FROM_STEP,
  bookableDraftDates,
  draftStep,
  offerableBookingDraft,
  type BookingDraft,
} from "@/lib/bookingDraft";
import { CUSTOMER_ADDRESS_PATH } from "@/hooks/useStartBooking";
import {
  pujarisForPackage,
  pujarisIncludedShort,
  type PackageTier,
  type ServicePujariConfig,
} from "@/lib/pujariTeam";
import {
  VIRTUAL_COUNTRIES,
  composePhysicalServiceAddress,
  savedAddressLines,
  customerBookablePackages,
  formatSlotTime,
  isSlotTooSoon,
  normalizeCalendarPref,
  virtualPujaCity,
  virtualPujaLocationLabel,
  type CalendarPref,
} from "@bseva/config";

interface BookingWizardProps {
  serviceId: string;
  pujaName: string;
  serviceCategories?: { slug?: string; name?: string }[];
  basePrices: {
    basic?: number;
    standard: number;
    premium: number;
  };
  /** Optional reimbursable add-on list prices (paise) */
  addonPrices?: {
    samagri?: number | null;
    alankaram?: number | null;
    food?: number | null;
    samagriAvailable?: boolean;
    /** Admin sells the kit on Standard/virtual bookings of this puja (off by default). */
    samagriKitAddon?: boolean;
    alankaramAvailable?: boolean;
    foodAvailable?: boolean;
  };
  /** Minimum hours before puja start (from service; default 48 = 2 days). */
  bookingLeadHours?: number;
  /** Per-package pujari team size (from admin catalog). */
  pujariTeam?: ServicePujariConfig | null;
  /** When in-person service is unavailable in the customer's area, allow Virtual Puja only. */
  forceVirtualOnly?: boolean;
  /** Per-service catalog flag. */
  serviceVirtualAvailable?: boolean;
  durationMinutes?: number | null;
  /** Null when Premium takes as long as Standard. */
  premiumDurationMinutes?: number | null;
}

function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata";
  } catch {
    return "Asia/Kolkata";
  }
}

function newIdempotencyKey() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

type BookingStep = 1 | 2 | 3 | 4;
type Tier = "basic" | "standard" | "premium";
type ServiceMode = "physical" | "virtual";
type CalendarType = CalendarPref;

type Step2FieldErrors = Partial<
  Record<
    | "bookingTime"
    | "bookingDate"
    | "address"
    | "doorNumber"
    | "locationText"
    | "mapLocation"
    | "city"
    | "customerTimezone"
    | "customerCountry",
    string
  >
>;

function RequiredMark() {
  return (
    <span className="text-destructive font-semibold ml-0.5" aria-hidden="true">
      *
    </span>
  );
}

function fieldHasError(errors: Step2FieldErrors, key: keyof Step2FieldErrors) {
  return Boolean(errors[key]);
}

/** Step-2 fields top to bottom (each marked data-booking-field), so a failed "Next" scrolls to the first to fix. */
const STEP2_FIELD_ORDER: (keyof Step2FieldErrors)[] = [
  "bookingTime",
  "bookingDate",
  "customerCountry",
  "customerTimezone",
  "address",
  "doorNumber",
  "locationText",
  "mapLocation",
  "city",
];

function savedAddressText(addr: CustomerAddress): string {
  return String(addr.location_label || addr.address || formatAddressLines(addr));
}

/** Older addresses were saved without a city: start from the district then (the City box stays editable). */
function savedAddressCity(addr: CustomerAddress): string {
  return String(addr.city || "").trim() || String(addr.district || "").trim();
}

/**
 * The booking on screen when the wizard last unmounted, and the page it was on. Switching the language remounts the
 * app on the same page: that booking carries on. Coming back to it after leaving the page offers it instead.
 */
let wizardLeftOn: { draftKey: string; path: string } | null = null;

function addonListPaise(
  selected: boolean,
  quoteCharge: number | undefined,
  listFromService: number | undefined,
  listFromQuote: number | undefined,
): number {
  const list = Math.max(0, Number(listFromService ?? listFromQuote ?? 0));
  if (!selected) return 0;
  const fromQuote = Math.max(0, Number(quoteCharge ?? 0));
  return fromQuote > 0 ? fromQuote : list;
}

function buildBookingBill(input: {
  quote: any | null;
  tier: Tier;
  basePrices: BookingWizardProps["basePrices"];
  settings: Record<string, string> | null;
  includeSamagri: boolean;
  includeAlankaram: boolean;
  includeFood: boolean;
  addonPrices?: BookingWizardProps["addonPrices"];
}) {
  const { quote, tier, basePrices, settings, includeSamagri, includeAlankaram, includeFood, addonPrices } =
    input;
  const gstPercent = Number(quote?.gstPercent ?? settings?.gstPercent ?? 18);
  if (quote && Number.isFinite(Number(quote.totalAmount))) {
    return {
      basePrice: Number(quote.basePrice ?? quote.mainPuja ?? 0),
      locationAdjustment: Number(quote.locationAdjustment ?? 0),
      samagri: Number(quote.samagri ?? 0),
      alankaram: Number(quote.alankaram ?? 0),
      foodPrasadam: Number(quote.foodPrasadam ?? quote.food ?? 0),
      food: Number(quote.foodPrasadam ?? quote.food ?? 0),
      peakFee: Number(quote.peakFee ?? 0),
      subtotal: Number(quote.subtotal ?? 0),
      gstPercent,
      customerPlatformFee: Number(quote.customerPlatformFee ?? 0),
      gatewayFee: Number(quote.gatewayFee ?? 0),
      gatewayName: String(quote.gatewayName ?? ""),
      gstAmount: Number(quote.gstAmount ?? 0),
      totalAmount: Number(quote.totalAmount),
      isPeakDay: Boolean(quote.peakReason || Number(quote.peakFee ?? 0) > 0),
    };
  }
  const basePrice = quote
    ? Number(quote.basePrice ?? quote.mainPuja ?? 0)
    : Number(basePrices[tier] || basePrices.standard || 0);
  const locAdj = quote ? Number(quote.locationAdjustment ?? 0) : 0;
  const peakFee = quote ? Number(quote.peakFee ?? 0) : 0;
  const samagri = addonListPaise(
    includeSamagri,
    quote?.samagri,
    addonPrices?.samagri ?? undefined,
    quote?.samagriListPrice,
  );
  const alankaram = addonListPaise(
    includeAlankaram,
    quote?.alankaram,
    addonPrices?.alankaram ?? undefined,
    quote?.alankaramListPrice,
  );
  const foodOn = Boolean(addonPrices?.foodAvailable);
  const food = addonListPaise(
    includeFood && foodOn,
    quote?.foodPrasadam ?? quote?.food,
    addonPrices?.food ?? undefined,
    quote?.foodListPrice,
  );
  const discount = quote ? Number(quote.discount ?? 0) : 0;
  const adjustedBase = basePrice + locAdj;
  const subtotal = Math.max(0, adjustedBase + peakFee + samagri + alankaram + food - discount);
  const gstAmount = Math.round((subtotal * gstPercent) / 100);
  const totalAmount = subtotal + gstAmount;
  return {
    basePrice,
    locationAdjustment: locAdj,
    samagri,
    alankaram,
    foodPrasadam: food,
    food,
    peakFee,
    subtotal,
    customerPlatformFee: 0,
    gatewayFee: 0,
    gatewayName: "",
    gstPercent,
    gstAmount,
    totalAmount,
    isPeakDay: Boolean(quote?.peakReason || peakFee > 0),
  };
}

type RefundMethod = "cashfree" | "wallet" | "either";

// The admin-managed cancellation policy names one refund destination ("... refund to your Customer Wallet"); the
// percentages stay as written and where the refund goes is shown separately, for the payment method used.
function refundPointBody(body: string): string {
  return body.replace(/\s+to\s+(your\s+)?Customer Wallet(?=[.,;]|$)/i, "");
}

function refundDestinationKey(method: RefundMethod): string {
  return method === "cashfree" ? "pay.refundToOriginal" : method === "wallet" ? "pay.refundToWallet" : "pay.refundEither";
}

export default function BookingWizard({
  serviceId,
  pujaName,
  serviceCategories,
  basePrices,
  addonPrices,
  bookingLeadHours = 48,
  pujariTeam,
  forceVirtualOnly = false,
  serviceVirtualAvailable = true,
  durationMinutes,
  premiumDurationMinutes,
}: BookingWizardProps) {
  const { t, lang } = useI18n();
  // The exact notice period ("1 hour", "36 hours", "3 days"), as in the app.
  const leadText = (hours: number) => bookingLeadText(hours, t);
  const [, setLocation] = useLocation();
  const { refresh: refreshServiceAvailability, addressId: availabilityAddressId } = useServiceAvailability();
  const { isAuthenticated, loading: authLoading, user } = useAuth();
  const { policies: legalPolicies } = useLegalPolicies([
    "booking_terms",
    "cancellation_policy",
  ]);
  const bookingTerms = policyBySlug(legalPolicies, "booking_terms");
  const cancellationPolicy = policyBySlug(legalPolicies, "cancellation_policy");
  const [currentStep, setCurrentStep] = useState<BookingStep>(1);
  const [samagriDownloading, setSamagriDownloading] = useState(false);
  const [tier, setTier] = useState<Tier>("standard");
  const [serviceMode, setServiceMode] = useState<ServiceMode>("physical");
  const [calendarType, setCalendarType] = useState<CalendarType>("solar");
  const [bookingDate, setBookingDate] = useState<Date | undefined>();
  // Neither is filled in for the customer: a preset day was easily booked by mistake.
  const [bookingTime, setBookingTime] = useState("");
  const [locationText, setLocationText] = useState("");
  const [doorNumber, setDoorNumber] = useState("");
  const [landmark, setLandmark] = useState("");
  const [city, setCity] = useState("");
  const [bookingDistrict, setBookingDistrict] = useState("");
  const [bookingState, setBookingState] = useState("");
  const [bookingPincode, setBookingPincode] = useState("");
  const [lat, setLat] = useState<number | null>(null);
  const [lng, setLng] = useState<number | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [selectedAddressId, setSelectedAddressId] = useState<string>("new");
  const [savedAddresses, setSavedAddresses] = useState<CustomerAddress[]>([]);
  const [savedAddressLoading, setSavedAddressLoading] = useState(false);
  const [newAddressLabel, setNewAddressLabel] = useState("");
  const [specialInstructions, setSpecialInstructions] = useState("");
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // What the customer ticked (kept in the draft). It only counts while the kit is on sale for this puja, so a draft
  // from before the admin turned it off never adds the kit.
  const [samagriChosen, setIncludeSamagri] = useState(false);
  const samagriKitForSale = addonPrices?.samagriAvailable !== false && Boolean(addonPrices?.samagriKitAddon);
  const includeSamagri = samagriChosen && samagriKitForSale;
  const [samagriList, setSamagriList] = useState<PreparationView | null>(null);
  const [includeAlankaram, setIncludeAlankaram] = useState(false);
  const [includeFood, setIncludeFood] = useState(false);
  const [addonConfirm, setAddonConfirm] = useState<null | "samagri" | "alankaram" | "food">(null);
  const [wallet, setWallet] = useState<{ balance?: number; wallet?: { balance_paise: number } } | null>(null);
  // Online checkout is offered only when the server says the gateway is configured; wallet stays available.
  const [onlineEnabled, setOnlineEnabled] = useState(false);
  // Super Admin can switch the customer wallet off: then the only way to pay is online.
  const [walletEnabled, setWalletEnabled] = useState(true);
  const [payMethod, setPayMethod] = useState<"cashfree" | "wallet">("wallet");
  // The default selection is not a choice: until the customer picks a method, Review shows both refund cases.
  const [payMethodChosen, setPayMethodChosen] = useState(false);
  const reviewRefundMethod: RefundMethod = !walletEnabled
    ? "cashfree"
    : !onlineEnabled
      ? "wallet"
      : payMethodChosen
        ? payMethod
        : "either";
  const [quote, setQuote] = useState<any>(null);
  const [panchang, setPanchang] = useState<any>(null);
  const [recurring, setRecurring] = useState<"none" | "weekly" | "monthly" | "selected_dates">("none");
  const [recurringCount, setRecurringCount] = useState(4);
  const [selectedDates, setSelectedDates] = useState<Date[]>([]);
  const [extraDate, setExtraDate] = useState<Date | undefined>();
  const [extraDatePickerOpen, setExtraDatePickerOpen] = useState(false);
  const [step2Errors, setStep2Errors] = useState<Step2FieldErrors>({});
  const [customerTimezone, setCustomerTimezone] = useState(browserTimezone);
  const [customerCountry, setCustomerCountry] = useState("IN");
  const [vpnBlocked, setVpnBlocked] = useState(false);
  const [vpnMessage, setVpnMessage] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const draftReady = useRef(false);
  // An unfinished booking found on opening the page, waiting for the answer to "Continue your booking?".
  const [draftOffer, setDraftOffer] = useState<BookingDraft | null>(null);
  const restoredAddress = useRef(false);
  const bookingCompleted = useRef(false);
  const lastSubmitSignature = useRef<string | null>(null);
  const wizardRef = useRef<HTMLDivElement>(null);
  const { config: publicConfig } = usePublicConfig();
  // The puja's clock: India for a puja at home, the customer's own for a virtual one (as on the server).
  const slotTimeZone = serviceMode === "virtual" ? customerTimezone : "Asia/Kolkata";
  const settings = {
    virtualPujaEnabled: publicConfig.virtual_puja_enabled ? "true" : "false",
    gstPercent: "18",
  };

  const draftKey = user?.id ? `bseva:booking-draft:${user.id}:${serviceId}` : null;

  function restoreDraft(draft: BookingDraft, maxStep: 3 | 4) {
    const d = draft as Record<string, any>;
    setCurrentStep(draftStep(d.currentStep, maxStep));
    if (["basic", "standard", "premium"].includes(d.tier)) setTier(d.tier);
    if (["physical", "virtual"].includes(d.serviceMode)) {
      // In-person booking may have closed for the customer's addresses since then (forceVirtualOnly).
      setServiceMode(forceVirtualOnly && virtualEnabled ? "virtual" : d.serviceMode);
    }
    if (typeof d.selectedAddressId === "string") setSelectedAddressId(d.selectedAddressId);
    else if (d.addressMode === "saved" && d.savedAddressId) setSelectedAddressId(String(d.savedAddressId));
    else if (d.addressMode === "saved" && d.savedAddresses?.[0]?.id) setSelectedAddressId(String(d.savedAddresses[0].id));
    else if (d.addressMode === "new") setSelectedAddressId("new");
    if (typeof d.newAddressLabel === "string") setNewAddressLabel(d.newAddressLabel);
    if (d.calendarType) setCalendarType(normalizeCalendarPref(d.calendarType));
    if (d.bookingDate) setBookingDate(new Date(`${d.bookingDate}T12:00:00`));
    if (d.bookingTime) setBookingTime(d.bookingTime);
    setLocationText(d.locationText || "");
    setDoorNumber(d.doorNumber || "");
    setLandmark(d.landmark || "");
    setCity(d.city || "");
    setLat(Number.isFinite(d.lat) ? d.lat : null);
    setLng(Number.isFinite(d.lng) ? d.lng : null);
    restoredAddress.current = Boolean(d.locationText || d.city || Number.isFinite(d.lat));
    setSpecialInstructions(d.specialInstructions || "");
    setIncludeSamagri(Boolean(d.includeSamagri));
    setIncludeAlankaram(Boolean(d.includeAlankaram));
    setIncludeFood(Boolean(d.includeFood));
    setRecurring(d.recurring || "none");
    setRecurringCount(Number(d.recurringCount || 4));
    setSelectedDates(bookableDraftDates(d.selectedDates, bookingLeadHours).map((x) => new Date(`${x}T12:00:00`)));
    setCustomerTimezone(d.customerTimezone || browserTimezone());
    setCustomerCountry(d.customerCountry || "IN");
    if (d.idempotencyKey) setIdempotencyKey(d.idempotencyKey);
  }

  // An unfinished booking is offered back ("Continue your booking?") instead of reopening silently where it was
  // left (it used to reopen on Payment with an old date); one whose date and time can no longer be booked is
  // dropped. A remount on the same page (switching the language) carries on where it was.
  useEffect(() => {
    if (draftReady.current) return;
    let draft: BookingDraft | null = null;
    const remount =
      draftKey != null && wizardLeftOn?.draftKey === draftKey && wizardLeftOn.path === window.location.pathname;
    wizardLeftOn = null;
    if (draftKey) {
      try {
        draft = offerableBookingDraft(sessionStorage.getItem(draftKey), bookingLeadHours, new Date(), remount);
        if (!draft) sessionStorage.removeItem(draftKey);
      } catch {
        draft = null;
      }
    }
    if (draft && !remount) {
      setDraftOffer(draft);
      return;
    }
    if (draft) restoreDraft(draft, 4);
    draftReady.current = true;
  }, [draftKey]);

  useEffect(
    () => () => {
      // Only a booking that was on screen carries on: an unanswered "Continue your booking?" is asked again.
      if (draftKey && draftReady.current) wizardLeftOn = { draftKey, path: window.location.pathname };
    },
    [draftKey],
  );

  function continueDraft() {
    if (draftOffer) restoreDraft(draftOffer, 3);
    setDraftOffer(null);
    draftReady.current = true;
  }

  function startOverDraft() {
    if (draftKey) sessionStorage.removeItem(draftKey);
    setDraftOffer(null);
    draftReady.current = true;
  }

  useEffect(() => {
    // Kept from the Details step on, so opening the package step and leaving leaves nothing to offer next time.
    if (!draftKey || !draftReady.current || submitting || bookingCompleted.current) return;
    if (currentStep < DRAFT_FROM_STEP) return;
    sessionStorage.setItem(
      draftKey,
      JSON.stringify({
        currentStep, tier, serviceMode, selectedAddressId, newAddressLabel, calendarType,
        bookingDate: bookingDate ? format(bookingDate, "yyyy-MM-dd") : null,
        bookingTime, locationText, doorNumber, landmark, city, lat, lng,
        specialInstructions, includeSamagri: samagriChosen, includeAlankaram, includeFood,
        recurring, recurringCount,
        selectedDates: selectedDates.map((d) => format(d, "yyyy-MM-dd")),
        customerTimezone, customerCountry, idempotencyKey,
      }),
    );
  }, [
    draftKey, currentStep, tier, serviceMode, selectedAddressId, newAddressLabel, calendarType, bookingDate, bookingTime,
    locationText, doorNumber, landmark, city, lat, lng, specialInstructions,
    samagriChosen, includeAlankaram, includeFood, recurring, recurringCount,
    selectedDates, customerTimezone, customerCountry, idempotencyKey, submitting,
  ]);

  useEffect(() => {
    if (bookingDate && isCalendarDayDisabled(bookingDate, bookingLeadHours)) {
      setBookingDate(undefined);
    }
  }, [bookingLeadHours, bookingDate]);

  useEffect(() => {
    if (!bookingDate) {
      setPanchang(null);
      return;
    }
    const qs = new URLSearchParams({ date: format(bookingDate, "yyyy-MM-dd"), calendar: "lunar" });
    api(`/panchang?${qs}`)
      .then(setPanchang)
      .catch(() => setPanchang(null));
  }, [bookingDate]);

  useEffect(() => {
    if (!isAuthenticated) return;
    api<{ wallet: { balance_paise: number } }>("/wallet")
      .then((w) => setWallet({ balance: w.wallet.balance_paise, wallet: w.wallet }))
      .catch(() => setWallet(null));
    paymentConfig()
      .then((c) => {
        setOnlineEnabled(Boolean(c.online_enabled));
        const walletOn = c.wallet_enabled !== false;
        setWalletEnabled(walletOn);
        if (c.online_enabled || !walletOn) setPayMethod("cashfree");
      })
      .catch(() => setOnlineEnabled(false));
  }, [isAuthenticated]);

  const selectedSavedAddress = useMemo(
    () => savedAddresses.find((a) => a.id === selectedAddressId) || null,
    [savedAddresses, selectedAddressId],
  );
  const isNewAddress = selectedAddressId === "new";
  // The City box is only needed when the address does not give one (a saved address with a city shows it on its card).
  const showCityField =
    isNewAddress || Boolean(selectedSavedAddress && !String(selectedSavedAddress.city || "").trim());

  useEffect(() => {
    if (!isAuthenticated || user?.role !== "customer") {
      setSavedAddresses([]);
      setSelectedAddressId("new");
      return;
    }
    setSavedAddressLoading(true);
    api<CustomerAddress[]>("/customer/addresses")
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : [];
        setSavedAddresses(list);
        if (!restoredAddress.current && list.length > 0) {
          // Start with the address the service-area check passed for, else the first one with a map pin: an
          // older address saved without a pin cannot be booked, so it must not be the default.
          const pinnedId = bookingAddressPins(list)[0]?.addressId;
          const first =
            list.find((a) => a.id === availabilityAddressId) || list.find((a) => a.id === pinnedId) || list[0];
          applySavedAddress(first);
        } else if (list.length === 0) {
          setSelectedAddressId("new");
        }
      })
      .catch(() => {
        setSavedAddresses([]);
        setSelectedAddressId("new");
      })
      .finally(() => setSavedAddressLoading(false));
  }, [isAuthenticated, user?.role]);

  function applySavedAddress(saved: CustomerAddress) {
    const pin = addressPin(saved);
    setSelectedAddressId(saved.id);
    setLocationText(savedAddressText(saved));
    setDoorNumber("");
    setLandmark("");
    setCity(savedAddressCity(saved));
    setLat(pin ? pin.lat : null);
    setLng(pin ? pin.lng : null);
    setGeoError(null);
  }

  function selectAddress(id: string) {
    // A message about the previous address (e.g. "Address must include map location") must not stay on the next one.
    setStep2Errors((e) => ({
      ...e,
      address: undefined,
      mapLocation: undefined,
      doorNumber: undefined,
      locationText: undefined,
      city: undefined,
    }));
    if (id === "new") {
      startNewAddress();
      return;
    }
    const saved = savedAddresses.find((a) => a.id === id);
    if (saved) applySavedAddress(saved);
  }

  // The chosen saved address is the source of truth for the booking's address, map pin and (when it has one) city.
  // A resumed booking reads it again, e.g. after the missing pin was added under Profile → Address.
  useEffect(() => {
    if (!selectedSavedAddress) return;
    const pin = addressPin(selectedSavedAddress);
    const text = savedAddressText(selectedSavedAddress);
    if (locationText !== text) setLocationText(text);
    if ((pin?.lat ?? null) !== lat) setLat(pin?.lat ?? null);
    if ((pin?.lng ?? null) !== lng) setLng(pin?.lng ?? null);
    const savedCity = String(selectedSavedAddress.city || "").trim();
    if (savedCity && savedCity !== city) setCity(savedCity);
    if (pin) setStep2Errors((e) => (e.mapLocation ? { ...e, mapLocation: undefined } : e));
  }, [selectedSavedAddress, locationText, lat, lng, city]);

  function startNewAddress() {
    setSelectedAddressId("new");
    setNewAddressLabel("");
    setLocationText("");
    setDoorNumber("");
    setLandmark("");
    setCity("");
    setLat(null);
    setLng(null);
    setGeoError(null);
  }

  function composedServiceAddress() {
    if (!isNewAddress) return locationText.trim();
    return [doorNumber.trim(), locationText.trim(), landmark.trim()].filter(Boolean).join(", ");
  }

  useEffect(() => {
    const qs = new URLSearchParams({
      service_id: serviceId,
      package_type: tier,
      city: city || "",
      include_samagri: includeSamagri ? "true" : "false",
      include_alankaram: includeAlankaram ? "true" : "false",
      include_food: includeFood ? "true" : "false",
    });
    if (bookingDate) qs.set("booking_date", format(bookingDate, "yyyy-MM-dd"));
    qs.set("mode", serviceMode === "virtual" ? "virtual" : "in_person");
    if (customerCountry) qs.set("country", customerCountry);
    // Ignore replies to earlier requests: a slow, outdated quote (e.g. one asked before the date was picked)
    // must never replace the current one, or the page shows a different total from the one charged.
    let outdated = false;
    api(`/quote?${qs}`)
      .then((q) => {
        if (!outdated) setQuote(q);
      })
      .catch(() => {
        if (!outdated) setQuote(null);
      });
    return () => {
      outdated = true;
    };
  }, [
    bookingDate,
    serviceId,
    tier,
    city,
    includeSamagri,
    includeAlankaram,
    includeFood,
    serviceMode,
    customerCountry,
  ]);

  useEffect(() => {
    let outdated = false;
    setSamagriList(null);
    // Without the list (not reviewed yet, or it could not be loaded) there is just no download button.
    api<PreparationView>(`/services/${serviceId}/preparation`)
      .then((list) => {
        if (!outdated && list?.verified && list.items?.length) setSamagriList(list);
      })
      .catch(() => undefined);
    return () => {
      outdated = true;
    };
  }, [serviceId, lang]);

  const samagriListPaise = Number(addonPrices?.samagri ?? quote?.samagriListPrice ?? 0);
  const samagriPrice = samagriListPaise;
  const alankaramPrice = Number(addonPrices?.alankaram || quote?.alankaramListPrice || 0);
  const foodPrice = Number(addonPrices?.food || quote?.foodListPrice || 0);
  const foodAvailable = Boolean(addonPrices?.foodAvailable);
  const deathRelated = isDeathRelatedService(serviceCategories);
  // Samagri: on by default for every puja unless admin turns it off. Selling the kit and Alankaram: admin-only.
  const showSamagri = addonPrices?.samagriAvailable !== false;
  // Premium home pujas include the samagri kit at no extra cost where the puja offers a kit (same rule as the server).
  const premiumIncludesSamagri = serviceMode !== "virtual" && showSamagri && samagriListPaise > 0;
  const samagriInPremium = tier === "premium" && premiumIncludesSamagri;
  const showSamagriList = showSamagri && !samagriInPremium && samagriList != null;
  const alankaramOffered =
    !deathRelated && Boolean(addonPrices?.alankaramAvailable) && alankaramPrice > 0;
  const showAlankaramComingSoon = !deathRelated && !alankaramOffered;
  const showSamagriOption = samagriInPremium || samagriKitForSale;
  const hasAddons = showSamagriOption || alankaramOffered || showAlankaramComingSoon || foodAvailable;

  async function downloadSamagriList() {
    setSamagriDownloading(true);
    try {
      await downloadSamagriListForService(serviceId, pujaName);
      toast.success(t("web.booking.samagriDownloaded"));
    } catch {
      toast.error(t("web.booking.samagriDownloadFailed"));
    } finally {
      setSamagriDownloading(false);
    }
  }

  function formatInr(paise: number): string {
    return rupees(paise);
  }

  function formatPlusPrice(paise: number): string {
    if (paise <= 0) return "—";
    return `+ ${formatInr(paise)}`;
  }

  function BookingTotalsSummary() {
    const samagriAmt = includeSamagri ? Number(bill.samagri || 0) : 0;
    const alankaramAmt = includeAlankaram ? Number(bill.alankaram || 0) : 0;
    const foodAmt = includeFood ? Number(bill.foodPrasadam || bill.food || 0) : 0;
    return (
      <div className="space-y-2 text-sm">
        <p className="text-xs text-muted-foreground pb-2 border-b border-border/60">
          {pujarisIncludedShort(selectedPujariCount, t)}
        </p>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">{t("booking.service")} ({tierDetails[tier].name})</span>
          <span className="font-medium tabular-nums">{formatInr(bill.basePrice)}</span>
        </div>
        {samagriInPremium ? (
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">{t("booking.samagri")}</span>
            <span className="font-medium text-emerald-700 dark:text-emerald-400">{t("booking.samagriIncludedInPremium")}</span>
          </div>
        ) : (
          includeSamagri &&
          samagriAmt > 0 && (
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("booking.samagri")}</span>
              <span className="font-medium tabular-nums">{formatInr(samagriAmt)}</span>
            </div>
          )
        )}
        {includeAlankaram && alankaramAmt > 0 && (
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">{t("booking.alankaram")}</span>
            <span className="font-medium tabular-nums">{formatInr(alankaramAmt)}</span>
          </div>
        )}
        {includeFood && foodAmt > 0 && (
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">{t("booking.food")}</span>
            <span className="font-medium tabular-nums">{formatInr(foodAmt)}</span>
          </div>
        )}
        {bill.peakFee > 0 && (
          <div className="flex justify-between gap-4 text-orange-700">
            <span>{t("booking.peakFee")}</span>
            <span className="font-medium tabular-nums">{formatInr(bill.peakFee)}</span>
          </div>
        )}
        <div className="flex justify-between gap-4 pt-1 border-t border-border">
          <span className="text-muted-foreground">{t("booking.subtotal")}</span>
          <span className="font-medium tabular-nums">{formatInr(bill.subtotal)}</span>
        </div>
        {bill.customerPlatformFee > 0 && (
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">{t("web.booking.platformFee")}</span>
            <span className="font-medium tabular-nums">{formatInr(bill.customerPlatformFee)}</span>
          </div>
        )}
        {bill.gatewayFee > 0 && (
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">{bill.gatewayName} Transaction Fee</span>
            <span className="font-medium tabular-nums">{formatInr(bill.gatewayFee)}</span>
          </div>
        )}
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">
            {t("booking.gst")} ({bill.gstPercent}%)
          </span>
          <span className="font-medium tabular-nums">{formatInr(bill.gstAmount)}</span>
        </div>
        <div className="flex justify-between gap-4 font-semibold text-base border-t border-border pt-2">
          <span>{t("booking.total")}</span>
          <span className="text-primary tabular-nums">{formatInr(bill.totalAmount)}</span>
        </div>
      </div>
    );
  }

  // Offer Samagri, Alankaram, and Food/Prasadam (when available) as customer opt-in.
  function requestAddon(kind: "samagri" | "alankaram" | "food", checked: boolean) {
    if (!checked) {
      if (kind === "samagri") setIncludeSamagri(false);
      else if (kind === "alankaram") setIncludeAlankaram(false);
      else setIncludeFood(false);
      return;
    }
    setAddonConfirm(kind);
  }

  function confirmAddon() {
    if (addonConfirm === "samagri") setIncludeSamagri(true);
    if (addonConfirm === "alankaram") setIncludeAlankaram(true);
    if (addonConfirm === "food") setIncludeFood(true);
    setAddonConfirm(null);
  }

  // Each add-on asks with its own title, price and description (Alankaram used to show Samagri's).
  const addonCopy =
    addonConfirm === "food"
      ? { title: t("booking.addFoodQ"), amount: foodPrice, detail: t("booking.foodArranged") }
      : addonConfirm === "alankaram"
        ? { title: t("booking.addAlankaramQ"), amount: alankaramPrice, detail: t("web.booking.alankaramDescription") }
        : addonConfirm === "samagri"
          ? { title: t("booking.addSamagriQ"), amount: samagriListPaise, detail: t("booking.samagriArranged") }
          : null;

  function AddonOptionsCard() {
    return (
      <>
        {showSamagriList && (
          <Card className="border border-border/80 bg-card shadow-sm">
            <CardContent className="p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0 flex-1 basis-60">
                <p className="font-semibold text-foreground tracking-tight">{t("mobile.samagriList")}</p>
                <p className="text-sm text-muted-foreground mt-1.5 leading-relaxed">{t("booking.samagriListNote")}</p>
              </div>
              <Button type="button" variant="outline" disabled={samagriDownloading} onClick={() => void downloadSamagriList()}>
                {samagriDownloading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Download className="h-4 w-4 mr-2" />}
                {t("web.booking.downloadSamagri")}
              </Button>
            </CardContent>
          </Card>
        )}
        {hasAddons && (
        <Card className="border border-border/80 bg-card shadow-sm">
          <CardContent className="p-5 space-y-4">
            <div>
              <p className="font-semibold text-foreground tracking-tight">
                {!showSamagriOption
                  ? t("booking.optionalAddons")
                  : alankaramOffered || showAlankaramComingSoon
                  ? t("booking.samagriAlankaramOptional")
                  : t("booking.samagriOptional")}
              </p>
              <p className="text-sm text-muted-foreground mt-1.5 leading-relaxed">
                {t("web.booking.addonsDescription")}
              </p>
            </div>
            {samagriInPremium && (
              <div className="flex items-start gap-3 rounded-lg p-3.5 border-[3px] border-primary bg-primary/10 shadow-sm">
                <Checkbox checked disabled className="mt-0.5" aria-label={t("booking.samagri")} />
                <div className="flex-1 min-w-0 flex justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">{t("booking.samagri")}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">{t("booking.samagriIncludedInPremiumNote")}</p>
                  </div>
                  <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400 shrink-0 text-right">
                    {t("booking.samagriIncludedInPremium")}
                  </p>
                </div>
              </div>
            )}
            {samagriKitForSale && !samagriInPremium && (
            <label
              className={cn(
                "flex items-start gap-3 rounded-lg p-3.5 cursor-pointer transition-colors",
                includeSamagri
                  ? "border-[3px] border-primary bg-primary/10 shadow-sm"
                  : "border border-border bg-background hover:border-muted-foreground/40"
              )}
            >
              <Checkbox
                checked={includeSamagri}
                onCheckedChange={(v) => requestAddon("samagri", !!v)}
                className="mt-0.5"
              />
              <div className="flex-1 min-w-0 flex justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{t("booking.samagri")}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t("web.booking.samagriArrangedShort")}</p>
                </div>
                <div className="text-right shrink-0">
                  <p
                    className={cn(
                      "text-sm font-semibold tabular-nums",
                      includeSamagri ? "text-primary" : "text-foreground"
                    )}
                  >
                    {samagriListPaise > 0 ? formatPlusPrice(samagriListPaise) : "—"}
                  </p>
                  {includeSamagri && samagriListPaise > 0 && (
                    <p className="text-[0.6875rem] text-muted-foreground mt-1">{t("booking.includedInTotal")}</p>
                  )}
                </div>
              </div>
            </label>
            )}
            {alankaramOffered && (
              <label
                className={cn(
                  "flex items-start gap-3 rounded-md p-3 cursor-pointer transition-colors",
                  includeAlankaram
                    ? "border-[3px] border-primary bg-primary/10 shadow-sm"
                    : "border border-border bg-card hover:border-muted-foreground/40"
                )}
              >
                <Checkbox
                  checked={includeAlankaram}
                  onCheckedChange={(v) => requestAddon("alankaram", !!v)}
                  className="mt-0.5"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between gap-2 flex-wrap">
                    <span className="font-medium">{t("booking.alankaram")}</span>
                    <span className="text-sm font-semibold shrink-0 tabular-nums">
                      {formatPlusPrice(alankaramPrice)}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t("web.booking.alankaramDescription")}
                  </p>
                </div>
              </label>
            )}
            {showAlankaramComingSoon && (
              <div
                className="flex items-start gap-3 rounded-md p-3 border border-dashed border-border bg-muted/30 opacity-80"
                aria-disabled
              >
                <Checkbox checked={false} disabled className="mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between gap-2 flex-wrap">
                    <span className="font-medium text-muted-foreground">{t("booking.alankaram")}</span>
                    <span className="text-[0.625rem] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400 shrink-0">
                      {t("common.comingSoon")}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t("web.booking.alankaramComingSoon")}
                  </p>
                </div>
              </div>
            )}
            {foodAvailable && (
              <label
                className={cn(
                  "flex items-start gap-3 rounded-md p-3 cursor-pointer transition-colors",
                  includeFood
                    ? "border-[3px] border-primary bg-primary/10 shadow-sm"
                    : "border border-border bg-card hover:border-muted-foreground/40"
                )}
              >
                <Checkbox
                  checked={includeFood}
                  onCheckedChange={(v) => requestAddon("food", !!v)}
                  className="mt-0.5"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between gap-2">
                    <span className="font-medium">{t("booking.food")}</span>
                    <span className="font-semibold text-primary shrink-0 tabular-nums">
                      {formatPlusPrice(foodPrice)}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t("web.booking.foodDescription")}
                  </p>
                  {includeFood && foodPrice > 0 && (
                    <p className="text-[0.6875rem] text-muted-foreground mt-1 text-right">{t("booking.includedInTotal")}</p>
                  )}
                </div>
              </label>
            )}
          </CardContent>
        </Card>
        )}

        <AlertDialog open={!!addonConfirm} onOpenChange={(o) => !o && setAddonConfirm(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{addonCopy?.title}</AlertDialogTitle>
              <AlertDialogDescription className="space-y-2 text-left">
                {/* A paid add-on is added to the total ("Included · + ₹1,000" read as both free and extra). */}
                <span className="block">
                  {addonCopy && addonCopy.amount > 0
                    ? t("booking.addonAddsToTotal", { amount: formatInr(addonCopy.amount) })
                    : t("booking.includedInTotal")}
                </span>
                <span className="block text-muted-foreground">{addonCopy?.detail}</span>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={confirmAddon}>{t("common.ok")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    );
  }

  const durationFor = (key: Tier) =>
    formatPujaDuration(
      lang,
      packageDurationMinutes({ duration_minutes: durationMinutes, premium_duration_minutes: premiumDurationMinutes }, key)
    );
  const durationFeature = (key: Tier) => (durationFor(key) ? [`${t("services.duration")}: ${durationFor(key)}`] : []);
  const tierDetails = {
    basic: {
      name: t("booking.basic"),
      description: t("booking.basicDesc"),
      features: [t("booking.feat.coreRites"), ...durationFeature("basic"), t("booking.feat.guidance")],
    },
    standard: {
      name: t("booking.standard"),
      description: t("booking.standardDesc"),
      features: [t("booking.feat.coreRites"), ...(showSamagri && samagriList ? [t("booking.feat.samagriList")] : []), ...durationFeature("standard"), t("booking.feat.afterGuidance")],
    },
    premium: {
      name: t("booking.premium"),
      description: premiumIncludesSamagri ? t("booking.premiumDescWithSamagri") : t("booking.premiumDesc"),
      features: [t("booking.feat.fullRites"), ...(premiumIncludesSamagri ? [t("booking.feat.deluxeKit")] : []), ...durationFeature("premium"), t("booking.feat.video"), t("booking.feat.prasadPacked")],
    },
  };

  /** Book Standard and Premium only (no Basic tier in customer flow). */
  const availableTiers = customerBookablePackages(basePrices) as Tier[];

  const tierPujariCount = (key: Tier) => pujarisForPackage(pujariTeam, key as PackageTier);
  const selectedPujariCount = tierPujariCount(tier);

  useEffect(() => {
    if (availableTiers.length && !availableTiers.includes(tier)) {
      setTier(availableTiers.includes("standard") ? "standard" : availableTiers[0]);
    }
  }, [availableTiers.join(","), tier]);

  const steps = [
    { number: 1, title: t("booking.package") },
    { number: 2, title: t("booking.details") },
    { number: 3, title: t("booking.review") },
    { number: 4, title: t("booking.payment") },
  ];

  const virtualEnabled =
    settings?.virtualPujaEnabled !== "false" && serviceVirtualAvailable !== false;

  useEffect(() => {
    if (!virtualEnabled && serviceMode === "virtual") {
      setServiceMode("physical");
    }
  }, [virtualEnabled, serviceMode]);

  useEffect(() => {
    if (forceVirtualOnly && virtualEnabled) {
      setServiceMode("virtual");
    }
  }, [forceVirtualOnly, virtualEnabled]);

  useEffect(() => {
    if (serviceMode !== "virtual") {
      setVpnBlocked(false);
      setVpnMessage("");
      return;
    }
    let cancelled = false;
    api<{ ok: boolean; blocked?: boolean; message?: string; country_code?: string }>(
      "/bookings/virtual-precheck",
      { method: "POST", body: "{}" },
    )
      .then((r) => {
        if (cancelled) return;
        if (r.blocked) {
          setVpnBlocked(true);
          setVpnMessage(r.message || t("booking.vpnBlocked"));
        } else {
          setVpnBlocked(false);
          setVpnMessage("");
          if (r.country_code) {
            const code = String(r.country_code).toUpperCase();
            setCustomerCountry((prev) =>
              VIRTUAL_COUNTRIES.some((c) => c.id === code) ? code : prev,
            );
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setVpnBlocked(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [serviceMode]);

  const bill = useMemo(
    () =>
      buildBookingBill({
        quote,
        tier,
        basePrices,
        settings,
        includeSamagri: includeSamagri && !samagriInPremium,
        includeAlankaram,
        includeFood,
        addonPrices,
      }),
    [quote, basePrices, tier, settings, includeSamagri, samagriInPremium, includeAlankaram, includeFood, addonPrices],
  );

  function validateStep2(): boolean {
    const err: Step2FieldErrors = {};
    // An emptied time box would otherwise pass here and only fail at Pay (the server needs a start time).
    if (!/^\d{1,2}:\d{2}/.test((bookingTime || "").trim())) err.bookingTime = t("web.muhurta.needTime");
    if (!bookingDate) err.bookingDate = t("booking.needDate");
    else if (isCalendarDayDisabled(bookingDate, bookingLeadHours)) {
      err.bookingDate = leadText(bookingLeadHours);
    } else {
      if (!err.bookingTime && isSlotTooSoon(format(bookingDate, "yyyy-MM-dd"), bookingTime, bookingLeadHours, slotTimeZone)) {
        err.bookingTime = leadText(bookingLeadHours);
      }
    }
    if (serviceMode === "virtual") {
      if (!customerTimezone.trim()) err.customerTimezone = t("booking.needTimezone");
      if (!customerCountry.trim()) err.customerCountry = t("booking.needCountry");
    } else {
      if (!isNewAddress) {
        const addr = composedServiceAddress();
        if (!selectedSavedAddress || !addr.trim()) err.address = t("booking.needAddress");
        // An older saved address without a map pin: its card says how to add one.
        else if (lat == null || lng == null) err.mapLocation = t("booking.needMap");
      } else {
        if (!doorNumber.trim()) err.doorNumber = t("booking.needDoor");
        if (!locationText.trim()) err.locationText = t("booking.needStreet");
        if (lat == null || lng == null) err.mapLocation = t("booking.needPin");
      }
      // Asked only where the City box is shown: a saved address with a city gives it.
      if (showCityField && !city.trim()) err.city = t("booking.needCity");
    }
    setStep2Errors(err);
    // Each message sits under its field: bring the first one into view (the Next button is far below them).
    const first = STEP2_FIELD_ORDER.find((key) => err[key]);
    if (!first) return true;
    requestAnimationFrame(() => {
      wizardRef.current
        ?.querySelector(`[data-booking-field="${first}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    toast.error(t("booking.completeFields"));
    return false;
  }

  function handleNextStep() {
    if (currentStep === 1) {
      if (!tier || !serviceMode) {
        toast.error(t("booking.needPackageMode"));
        return;
      }
      if (serviceMode === "virtual" && vpnBlocked) {
        toast.error(vpnMessage || t("booking.vpnBlocked"));
        return;
      }
    }
    if (currentStep === 2 && !validateStep2()) return;
    setStep2Errors({});
    setCurrentStep((s) => (s + 1) as BookingStep);
  }

  // Each step opens at its top: the page kept the previous step's scroll position, so "Next" at the bottom of the
  // long Details step opened Review half-way down. Nothing moves when the top of the steps is already in view.
  const shownStep = useRef(currentStep);
  useEffect(() => {
    if (shownStep.current === currentStep) return;
    shownStep.current = currentStep;
    const el = wizardRef.current;
    if (!el) return;
    const headerRoom = parseFloat(getComputedStyle(el).scrollMarginTop) || 0; // the sticky header's height
    const top = el.getBoundingClientRect().top;
    if (top < headerRoom || top > window.innerHeight) el.scrollIntoView({ block: "start" });
  }, [currentStep]);

  const inputErrorClass = "border-destructive ring-1 ring-destructive/30 focus-visible:ring-destructive";

  const handleSubmit = async () => {
    if (!bookingDate) {
      toast.error(t("booking.needDate"));
      return;
    }
    const isVirtual = serviceMode === "virtual";
    if (isVirtual && vpnBlocked) {
      toast.error(vpnMessage || t("booking.vpnBlocked"));
      return;
    }
    if (!isVirtual && (lat == null || lng == null)) {
      toast.error(t("booking.needLocation"));
      return;
    }
    try {
      setSubmitting(true);

      if (isVirtual) {
        const pre = await api<{ ok: boolean; blocked?: boolean; message?: string }>(
          "/bookings/virtual-precheck",
          { method: "POST", body: "{}" },
        );
        if (pre.blocked) {
          setVpnBlocked(true);
          setVpnMessage(pre.message || "");
          toast.error(
            pre.message ||
              t("booking.vpnBlocked"),
          );
          return;
        }
      }

      if (!isVirtual && isNewAddress) {
        const profile = await api<Record<string, unknown>>("/customer/profile").catch(() => ({}));
        const serviceAddress = composePhysicalServiceAddress({
          doorNumber,
          street: locationText,
          landmark,
        });
        const locationLabel = `${serviceAddress}${city ? `, ${city}` : ""}`;
        const resolvedCity = city.trim() || String(profile.city || "").trim();
        await api("/customer/addresses", {
          method: "POST",
          body: JSON.stringify({
            label: newAddressLabel.trim() || null,
            ...savedAddressLines(doorNumber, locationText),
            city: resolvedCity,
            district: bookingDistrict.trim() || String(profile.district || "").trim() || resolvedCity,
            state: bookingState.trim() || String(profile.state || "").trim() || resolvedCity,
            pincode: bookingPincode.trim() || String(profile.pincode || "").trim(),
            country: String(profile.country || "India"),
            location_label: locationLabel,
            latitude: lat,
            longitude: lng,
          }),
        });
        // Silent: a "checking" state here would swap this wizard out on the Book page while paying.
        await refreshServiceAvailability({ lat: Number(lat), lng: Number(lng), silent: true });
      }

      if (!isVirtual) {
        const avail = await api<{ service_available: boolean; message?: string }>(
          `/service-availability?lat=${lat}&lng=${lng}&service_id=${encodeURIComponent(serviceId)}`
        );
        if (!avail.service_available) {
          toast.error(avail.message || t(COMING_SOON_TITLE));
          return;
        }
      }

      const finalQuoteParams = new URLSearchParams({
        service_id: serviceId,
        package_type: tier,
        city: city || "",
        include_samagri: includeSamagri ? "true" : "false",
        include_alankaram: includeAlankaram ? "true" : "false",
        include_food: includeFood ? "true" : "false",
        booking_date: format(bookingDate, "yyyy-MM-dd"),
        mode: isVirtual ? "virtual" : "in_person",
        country: customerCountry,
      });
      const finalQuote = await api<any>(`/quote?${finalQuoteParams}`);
      const shownTotal = Number(quote?.totalAmount);
      setQuote(finalQuote);
      if (Number(finalQuote?.totalAmount) !== shownTotal) {
        // Never charge an amount the customer has not seen: show the new total and let them pay again.
        const amount = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(
          Number(finalQuote?.totalAmount ?? 0) / 100,
        );
        toast.error(t("pay.priceChanged", { amount }));
        return;
      }
      const submitSignature = JSON.stringify({
        serviceId, tier, serviceMode,
        bookingDate: format(bookingDate, "yyyy-MM-dd"),
        bookingTime, locationText: composedServiceAddress(), city, lat, lng,
        specialInstructions, includeSamagri: samagriChosen, includeAlankaram, includeFood,
        recurring, recurringCount,
        selectedDates: selectedDates.map((d) => format(d, "yyyy-MM-dd")),
        customerTimezone, customerCountry, payMethod,
      });
      const requestKey =
        lastSubmitSignature.current && lastSubmitSignature.current !== submitSignature
          ? newIdempotencyKey()
          : idempotencyKey;
      lastSubmitSignature.current = submitSignature;
      if (requestKey !== idempotencyKey) setIdempotencyKey(requestKey);

      const countryLabel = virtualPujaCity(customerCountry);
      const virtualLocation = virtualPujaLocationLabel(customerCountry, customerTimezone);

      // Pujari is assigned by admin after payment (service area already verified above).
      const result = await api<{
        id: string;
        booking_number: string;
        total_paise: number;
        meeting_url?: string;
        awaiting_pujari_assignment?: boolean;
        eligible_pujari_found?: boolean;
        admin_assignment_required?: boolean;
        assignment_status?: string;
        payment_required?: boolean;
        payment?: CheckoutSession;
      }>("/bookings", {
        method: "POST",
        headers: { "Idempotency-Key": requestKey },
        body: JSON.stringify({
          idempotency_key: requestKey,
          service_id: serviceId,
          package_type: tier,
          mode: isVirtual ? "virtual" : "in_person",
          booking_date: format(bookingDate, "yyyy-MM-dd"),
          start_time: bookingTime.length === 5 ? `${bookingTime}:00` : bookingTime,
          location_label: isVirtual
            ? virtualLocation
            : `${composedServiceAddress()}${city ? `, ${city}` : ""}`,
          address: isVirtual ? virtualLocation : composedServiceAddress(),
          city: isVirtual ? countryLabel : city,
          latitude: isVirtual ? undefined : lat,
          longitude: isVirtual ? undefined : lng,
          special_instructions: specialInstructions || undefined,
          terms_accepted: true,
          include_samagri: includeSamagri,
          include_alankaram: includeAlankaram,
          include_food: includeFood,
          recurring,
          recurring_count: recurring === "none" || recurring === "selected_dates" ? undefined : recurringCount,
          selected_dates:
            recurring === "selected_dates"
              ? selectedDates.map((d) => format(d, "yyyy-MM-dd"))
              : undefined,
          customer_timezone: isVirtual ? customerTimezone : undefined,
          customer_country: isVirtual ? customerCountry : undefined,
          payment_method: payMethod === "cashfree" ? "cashfree" : undefined,
        }),
      });
      if (result.payment_required && result.payment) {
        // Not confirmed yet: the booking is confirmed only after the server verifies the payment.
        bookingCompleted.current = true;
        if (draftKey) sessionStorage.removeItem(draftKey);
        setIdempotencyKey(newIdempotencyKey());
        toast.message(t("pay.redirecting"));
        try {
          await openCashfreeCheckout(result.payment);
        } catch (e: any) {
          toast.error(e?.message || t("pay.unavailable"));
          setLocation(`/payment/return?booking_id=${encodeURIComponent(result.id)}`);
        }
        return;
      }
      toast.success(
        result.awaiting_pujari_assignment
          ? Number((result as { offers_sent?: number }).offers_sent || 0) > 0
            ? t("booking.confirmedNearby")
            : t("booking.confirmedAssign")
          : t("booking.confirmedWallet"),
      );
      bookingCompleted.current = true;
      if (draftKey) sessionStorage.removeItem(draftKey);
      setIdempotencyKey(newIdempotencyKey());
      setLocation(`/booking/${result.id || result.booking_number}`);
    } catch (error: any) {
      if (error?.code === "PUJA_UNAVAILABLE_AT_ADDRESS") {
        toast.error(error.message);
      } else if (error?.code === "SERVICE_AREA_UNAVAILABLE" || isServiceAreaUnavailableError(error?.message)) {
        toast.error(t(COMING_SOON_TITLE), { description: t(COMING_SOON_BODY) });
      } else {
        toast.error(friendlyBookingError(error?.message, t) || t("booking.failed"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div ref={wizardRef} className="space-y-6 max-w-4xl mx-auto px-4 scroll-mt-24">
      <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
        {steps.map((step, index) => (
          <div key={step.number} className="flex items-center">
            <div className="flex flex-col items-center">
              <div
                className={cn(
                  "w-10 h-10 rounded-full flex items-center justify-center text-sm font-medium",
                  currentStep >= step.number ? "bg-primary text-white" : "bg-muted text-muted-foreground"
                )}
              >
                {currentStep > step.number ? <Check className="w-5 h-5" /> : step.number}
              </div>
              <span className="text-xs mt-1 font-medium text-foreground">{step.title}</span>
            </div>
            {index < steps.length - 1 && (
              <div className={cn("w-12 sm:w-20 h-1 mx-2", currentStep > step.number ? "bg-primary" : "bg-gray-200")} />
            )}
          </div>
        ))}
      </div>

      {currentStep === 1 && (
        <div className="space-y-6">
          <h3 className="text-xl font-semibold text-foreground">{t("booking.package")}</h3>
          <RadioGroup value={tier} onValueChange={(v) => setTier(v as Tier)} className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
            {availableTiers.map((key) => (
              <Label
                key={key}
                htmlFor={key}
                className={cn(
                  "flex flex-col items-stretch w-full cursor-pointer rounded-lg p-4 transition-colors",
                  tier === key
                    ? "border-[3px] border-primary bg-primary/10 shadow-sm"
                    : "border border-border bg-background hover:border-muted-foreground/40"
                )}
              >
                <RadioGroupItem value={key} id={key} className="sr-only" />
                <div className="flex w-full items-start justify-between gap-3 mb-2">
                  <span className="font-semibold text-foreground">{tierDetails[key].name}</span>
                  <span className="text-lg font-bold text-primary shrink-0 whitespace-nowrap">
                    ₹{(Number(basePrices[key] || 0) / 100).toLocaleString("en-IN")}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground mb-2 w-full leading-relaxed">{tierDetails[key].description}</p>
                <p className="text-sm font-medium text-foreground mb-3 w-full">
                  {pujarisIncludedShort(tierPujariCount(key), t)}
                </p>
                <ul className="text-xs text-muted-foreground space-y-1 w-full">
                  {tierDetails[key].features.map((f) => (
                    <li key={f} className="flex items-center gap-1">
                      <Check className="w-3 h-3 text-primary" /> {f}
                    </li>
                  ))}
                </ul>
              </Label>
            ))}
          </RadioGroup>

          <div className="space-y-3">
            <Label>{t("booking.mode")}</Label>
            <RadioGroup
              value={serviceMode}
              onValueChange={(v) => setServiceMode(v as ServiceMode)}
              className="grid grid-cols-1 md:grid-cols-2 gap-3"
            >
              {!forceVirtualOnly && (
              <Label
                className={cn(
                  "flex flex-col items-start w-full cursor-pointer rounded-lg p-4 transition-colors",
                  serviceMode === "physical"
                    ? "border-[3px] border-primary bg-primary/10 shadow-sm"
                    : "border border-border bg-background hover:border-muted-foreground/40"
                )}
              >
                <RadioGroupItem value="physical" className="sr-only" />
                <span className="font-medium">{t("booking.physical")}</span>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{t("web.booking.atCustomerLocation")}</p>
              </Label>
              )}
              {virtualEnabled && (
                <Label
                  className={cn(
                    "flex flex-col items-start w-full cursor-pointer rounded-lg p-4 transition-colors",
                    serviceMode === "virtual"
                      ? "border-[3px] border-primary bg-primary/10 shadow-sm"
                      : "border border-border bg-background hover:border-muted-foreground/40"
                  )}
                >
                  <RadioGroupItem value="virtual" className="sr-only" />
                  <span className="font-medium">{t("booking.virtual")}</span>
                  <p className="text-xs text-muted-foreground mt-1">{t("web.booking.virtualSession")}</p>
                </Label>
              )}
            </RadioGroup>
            {serviceMode === "virtual" && vpnBlocked && (
              <p className="text-sm text-destructive">{vpnMessage}</p>
            )}
            {forceVirtualOnly && virtualEnabled && (
              <p className="text-xs text-muted-foreground">
                {t("web.booking.virtualOnlyNotice")}
              </p>
            )}
          </div>
        </div>
      )}

      {currentStep === 2 && (
        <div className="space-y-6">
          <h3 className="text-xl font-semibold text-foreground">{t("booking.details")}</h3>

          <DateTimeSlots
            date={bookingDate}
            time={bookingTime}
            onDateChange={(date) => {
              setBookingDate(date);
              setStep2Errors((e) => ({ ...e, bookingDate: undefined, bookingTime: undefined }));
            }}
            onTimeChange={(time) => {
              setBookingTime(time);
              setStep2Errors((e) => ({ ...e, bookingTime: undefined }));
            }}
            leadHours={bookingLeadHours}
            timeZone={slotTimeZone}
            durationMinutes={packageDurationMinutes(
              { duration_minutes: durationMinutes, premium_duration_minutes: premiumDurationMinutes },
              tier,
            )}
            dateError={step2Errors.bookingDate}
            timeError={step2Errors.bookingTime}
            dateNote={
              <>
                {/* A broken notice rule is shown once, as the error (the same sentence used to appear again as the hint). */}
                {step2Errors.bookingDate !== leadText(bookingLeadHours) && (
                  <p className="text-xs text-muted-foreground">{leadText(bookingLeadHours)}</p>
                )}
                {panchang && (
                  <Card className="border-orange-200 bg-primary/5">
                    <CardContent className="p-4 text-sm space-y-1">
                      <p className="font-medium text-foreground">{t("calendar.panchangam")}</p>
                      <p>
                        <span className="font-medium">{t("calendar.tithi")}</span> {panchang.tithi} ({panchang.paksha})
                      </p>
                      <p>
                        <span className="font-medium">{t("calendar.nakshatra")}</span> {panchang.nakshatra}
                      </p>
                      <p>
                        <span className="font-medium">{t("calendar.lunarMonth")}</span> {panchang.lunarMonth} — {t("calendar.lunarDay", { day: panchang.lunarDay })}
                      </p>
                      <p>
                        <span className="font-medium">{t("calendar.rahuKalam")}</span> {panchang.rahukaalam}
                      </p>
                      {Number(quote?.peakFee || 0) > 0 && (
                        <Badge className="bg-orange-100 text-orange-800 mt-1">{t("booking.weekendSurge")}</Badge>
                      )}
                    </CardContent>
                  </Card>
                )}
              </>
            }
          />

          {serviceMode === "virtual" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2" data-booking-field="customerCountry">
                <Label>
                  {t("booking.yourCountry")}
                  <RequiredMark />
                </Label>
                <Select
                  value={customerCountry}
                  onValueChange={(v) => {
                    setCustomerCountry(v);
                    setStep2Errors((e) => ({ ...e, customerCountry: undefined }));
                  }}
                >
                  <SelectTrigger className={cn(fieldHasError(step2Errors, "customerCountry") && inputErrorClass)}>
                    <SelectValue placeholder={t("booking.selectCountry")} />
                  </SelectTrigger>
                  <SelectContent>
                    {VIRTUAL_COUNTRIES.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {t(`web.country.${c.id}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {step2Errors.customerCountry && (
                  <p className="text-xs text-destructive">{step2Errors.customerCountry}</p>
                )}
              </div>
              <div className="space-y-2" data-booking-field="customerTimezone">
                <Label>
                  {t("booking.yourTimezone")}
                  <RequiredMark />
                </Label>
                <Select
                  value={customerTimezone}
                  onValueChange={(v) => {
                    setCustomerTimezone(v);
                    setStep2Errors((e) => ({ ...e, customerTimezone: undefined }));
                  }}
                >
                  <SelectTrigger className={cn(fieldHasError(step2Errors, "customerTimezone") && inputErrorClass)}>
                    <SelectValue placeholder={t("booking.selectTimezone")} />
                  </SelectTrigger>
                  <SelectContent>
                    {(publicConfig.customer_timezones?.length
                      ? publicConfig.customer_timezones
                      : [{ id: "Asia/Kolkata", label: t("booking.timezoneIndia") }]
                    )
                      .concat(
                        customerTimezone &&
                          !(publicConfig.customer_timezones || []).some((z) => z.id === customerTimezone)
                          ? [{ id: customerTimezone, label: customerTimezone }]
                          : [],
                      )
                      .map((z) => (
                        <SelectItem key={z.id} value={z.id}>
                          {z.label}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                {step2Errors.customerTimezone && (
                  <p className="text-xs text-destructive">{step2Errors.customerTimezone}</p>
                )}
                <p className="text-xs text-muted-foreground">{t("booking.timezoneVirtualHint")}</p>
              </div>
            </div>
          )}

          {serviceMode !== "virtual" && (
          <div className="space-y-3">
            <Label>
              {t("booking.address")}
              <RequiredMark />
            </Label>
            {savedAddressLoading ? (
              <p className="text-sm text-muted-foreground">{t("booking.loadingSavedAddress")}</p>
            ) : (
              <Select value={isNewAddress ? "new" : selectedAddressId} onValueChange={selectAddress}>
                <SelectTrigger
                  data-booking-field="address"
                  className={cn(fieldHasError(step2Errors, "address") && inputErrorClass)}
                >
                  <SelectValue placeholder={t("booking.selectAddress")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="new">{t("booking.addNewAddress")}</SelectItem>
                  {savedAddresses.map((addr) => {
                    const text =
                      String(addr.label || addr.location_label || addr.address || formatAddressLines(addr));
                    return (
                      <SelectItem key={addr.id} value={addr.id}>
                        {text.length > 80 ? `${text.slice(0, 80)}…` : text}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            )}
            {step2Errors.address && <p className="text-xs text-destructive">{step2Errors.address}</p>}

            {!isNewAddress && selectedSavedAddress ? (
              <div
                data-booking-field="mapLocation"
                className={cn(
                  "rounded-md border border-border bg-muted/20 p-3 text-sm space-y-1",
                  fieldHasError(step2Errors, "mapLocation") && "border-destructive ring-1 ring-destructive/30",
                )}
              >
                {selectedSavedAddress.label ? (
                  <p className="font-medium text-foreground">{selectedSavedAddress.label}</p>
                ) : null}
                <p className="font-medium text-foreground">
                  {selectedSavedAddress.location_label || selectedSavedAddress.address || formatAddressLines(selectedSavedAddress)}
                </p>
                {selectedSavedAddress.city ? (
                  <p className="text-muted-foreground">{t("web.booking.cityValue", { city: selectedSavedAddress.city })}</p>
                ) : null}
                {/* An older saved address without a map pin: say why it cannot be used, not only outline it. */}
                {step2Errors.mapLocation && <p className="text-xs text-destructive">{step2Errors.mapLocation}</p>}
                {lat != null && lng != null ? (
                  <p className="text-xs text-muted-foreground flex items-center gap-1">
                    <MapPin size="0.75rem" /> {t("web.booking.assignedPujariLocation")}
                    {` · GPS ${lat.toFixed(4)}, ${lng.toFixed(4)}`}
                  </p>
                ) : (
                  // …and how to fix it from here: add the pin under Profile → Address (this booking is offered back on
                  // return, and the address is read again), or book at a new address instead.
                  <div className="space-y-2 pt-1">
                    <p className="text-xs text-foreground">{t("booking.savedAddressNoPin")}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={() => setLocation(CUSTOMER_ADDRESS_PATH)}>
                        <MapPin className="w-4 h-4 mr-1" /> {t("address.editAddress")}
                      </Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => selectAddress("new")}>
                        {t("booking.addNewAddress")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ) : isNewAddress ? (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">{t("web.booking.newAddress")}</p>
                <div className="space-y-2">
                  <Label htmlFor="booking-address-label">{t("address.shortName")}</Label>
                  <Input
                    id="booking-address-label"
                    value={newAddressLabel}
                    onChange={(e) => setNewAddressLabel(e.target.value)}
                    placeholder={t("address.labelPlaceholder")}
                  />
                </div>
                <div className="space-y-2" data-booking-field="doorNumber">
                  <Label htmlFor="booking-door">
                    {t("booking.doorNumber")}
                    <RequiredMark />
                  </Label>
                  <Input
                    id="booking-door"
                    value={doorNumber}
                    onChange={(e) => {
                      setDoorNumber(e.target.value);
                      if (e.target.value.trim()) setStep2Errors((er) => ({ ...er, doorNumber: undefined }));
                    }}
                    placeholder={t("booking.doorNumber")}
                    aria-invalid={fieldHasError(step2Errors, "doorNumber")}
                    className={cn(fieldHasError(step2Errors, "doorNumber") && inputErrorClass)}
                  />
                  {step2Errors.doorNumber && (
                    <p className="text-xs text-destructive">{step2Errors.doorNumber}</p>
                  )}
                </div>
                <div className="space-y-2" data-booking-field="locationText">
                  <Label htmlFor="booking-street">
                    {t("booking.streetPh")}
                    <RequiredMark />
                  </Label>
                  <Textarea
                    id="booking-street"
                    value={locationText}
                    onChange={(e) => {
                      setLocationText(e.target.value);
                      if (e.target.value.trim()) setStep2Errors((er) => ({ ...er, locationText: undefined }));
                    }}
                    placeholder={t("booking.streetPh")}
                    rows={3}
                    aria-invalid={fieldHasError(step2Errors, "locationText")}
                    className={cn(fieldHasError(step2Errors, "locationText") && inputErrorClass)}
                  />
                  {step2Errors.locationText && (
                    <p className="text-xs text-destructive">{step2Errors.locationText}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="booking-landmark">{t("web.booking.landmarkOptional")}</Label>
                  <Input
                    id="booking-landmark"
                    value={landmark}
                    onChange={(e) => setLandmark(e.target.value)}
                    placeholder={t("booking.landmarkPh")}
                  />
                </div>
                <div
                  data-booking-field="mapLocation"
                  className={cn(
                    fieldHasError(step2Errors, "mapLocation") &&
                      "rounded-lg ring-1 ring-destructive/40 p-0.5",
                  )}
                >
                <MapLocationPicker
                  value={
                    {
                      address_line1: doorNumber,
                      address_line2: locationText,
                      city,
                      district: "",
                      state: "",
                      pincode: "",
                      country: "India",
                      location_label: locationText || city || "",
                      latitude: lat,
                      longitude: lng,
                    } satisfies AddressValue
                  }
                  onChange={(v) => {
                    setLat(v.latitude);
                    setLng(v.longitude);
                    const door = v.address_line1?.trim() || "";
                    if (door) setDoorNumber(door);
                    const street =
                      (v.address_line2 || "").trim() ||
                      (v.location_label || "").trim();
                    if (street) setLocationText(street);
                    const pickedCity = v.city?.trim() || "";
                    if (pickedCity) setCity(pickedCity);
                    if (v.district?.trim()) setBookingDistrict(v.district.trim());
                    if (v.state?.trim()) setBookingState(v.state.trim());
                    if (v.pincode?.trim()) setBookingPincode(v.pincode.trim());
                    setGeoError(null);
                    // Fields the map filled in are no longer missing.
                    setStep2Errors((er) => ({
                      ...er,
                      mapLocation: v.latitude != null && v.longitude != null ? undefined : er.mapLocation,
                      doorNumber: door ? undefined : er.doorNumber,
                      locationText: street ? undefined : er.locationText,
                      city: pickedCity ? undefined : er.city,
                    }));
                  }}
                />
                </div>
                {step2Errors.mapLocation && (
                  <p className="text-xs text-destructive">{step2Errors.mapLocation}</p>
                )}
                <p className="text-xs text-muted-foreground flex items-center gap-1">
                  <MapPin size="0.75rem" /> {t("web.booking.pinHint")}
                  {lat != null && lng != null ? ` · GPS ${lat.toFixed(4)}, ${lng.toFixed(4)}` : ""}
                </p>
                {geoError && <p className="text-xs text-destructive">{geoError}</p>}
              </div>
            ) : null}

            {/* Hidden for a saved address that has a city (its card shows it); prefilled from the district otherwise. */}
            {showCityField && (
              <div className="space-y-2" data-booking-field="city">
                <Label htmlFor="booking-city">
                  {t("address.city")}
                  <RequiredMark />
                </Label>
                <Input
                  id="booking-city"
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value);
                    if (e.target.value.trim()) setStep2Errors((er) => ({ ...er, city: undefined }));
                  }}
                  placeholder={t("address.city")}
                  aria-invalid={fieldHasError(step2Errors, "city")}
                  className={cn(fieldHasError(step2Errors, "city") && inputErrorClass)}
                />
                {step2Errors.city && <p className="text-xs text-destructive">{step2Errors.city}</p>}
              </div>
            )}
          </div>
          )}
          {serviceMode === "virtual" && (
            <p className="text-sm text-muted-foreground rounded-md border p-3">
              {t("web.booking.timezoneNotice", { timezone: customerTimezone })}
            </p>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>{t("booking.recurring")}</Label>
              <Select
                value={recurring}
                onValueChange={(v) => setRecurring(v as "none" | "weekly" | "monthly" | "selected_dates")}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t("booking.recurring.none")}</SelectItem>
                  <SelectItem value="weekly">{t("booking.recurring.weekly")}</SelectItem>
                  <SelectItem value="monthly">{t("booking.recurring.monthly")}</SelectItem>
                  <SelectItem value="selected_dates">{t("booking.recurring.selected")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {recurring !== "none" && recurring !== "selected_dates" && (
              <div className="space-y-2">
                <Label>{t("booking.recurring.count")}</Label>
                <Input
                  type="number"
                  min={2}
                  max={52}
                  value={recurringCount}
                  onChange={(e) => setRecurringCount(Number(e.target.value) || 2)}
                />
              </div>
            )}
          </div>
          {recurring === "selected_dates" && (
            <div className="space-y-2">
              <Label>{t("booking.recurring.addDates")}</Label>
              <div className="flex flex-wrap gap-2 items-end">
                <Popover open={extraDatePickerOpen} onOpenChange={setExtraDatePickerOpen}>
                  <PopoverTrigger asChild>
                    <Button type="button" variant="outline">
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {extraDate ? formatDisplayDate(extraDate) : t("booking.recurring.pickDate")}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar
                      mode="single"
                      selected={extraDate}
                      onSelect={(date) => {
                        setExtraDate(date);
                        if (date) setExtraDatePickerOpen(false);
                      }}
                      disabled={(date) => isCalendarDayDisabled(date, bookingLeadHours)}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    if (!extraDate) return;
                    const key = format(extraDate, "yyyy-MM-dd");
                    if (selectedDates.some((d) => format(d, "yyyy-MM-dd") === key)) return;
                    setSelectedDates((prev) => [...prev, extraDate].sort((a, b) => a.getTime() - b.getTime()));
                    setExtraDate(undefined);
                  }}
                >
                  {t("common.add")}
                </Button>
              </div>
              <ul className="text-sm space-y-1">
                {selectedDates.map((d) => (
                  <li key={format(d, "yyyy-MM-dd")} className="flex justify-between gap-2">
                    <span>{formatDisplayDate(d)}</span>
                    <button
                      type="button"
                      className="text-xs text-red-600"
                      onClick={() =>
                        setSelectedDates((prev) => prev.filter((x) => format(x, "yyyy-MM-dd") !== format(d, "yyyy-MM-dd")))
                      }
                    >
                      {t("common.remove")}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="space-y-2">
            <Label>{t("booking.special")}</Label>
            <Textarea value={specialInstructions} onChange={(e) => setSpecialInstructions(e.target.value)} />
          </div>
        </div>
      )}

      {currentStep === 3 && (
        <div className="space-y-4">
          <h3 className="text-xl font-semibold text-foreground">{t("booking.review")}</h3>
          <Card>
            <CardContent className="p-6 space-y-3 text-sm">
              <div className="flex justify-between">
                <div>
                  <p className="text-lg">
                    <PujaTitle name={pujaName} />
                  </p>
                  <Badge className="bg-primary mt-1">
                    {tierDetails[tier].name} ·{" "}
                    {serviceMode === "virtual" ? t("booking.virtual") : t("booking.physical")}
                  </Badge>
                  <p className="text-sm text-muted-foreground mt-2">{pujarisIncludedShort(selectedPujariCount, t)}</p>
                </div>
              </div>
              <p>
                <span className="text-muted-foreground">{t("booking.reviewDate")} </span>
                {bookingDate ? formatDisplayDate(bookingDate) : "—"} {formatSlotTime(bookingTime)}
                {serviceMode === "virtual" ? ` (${customerTimezone})` : ""}
              </p>
              {durationFor(tier) ? (
                <p>
                  <span className="text-muted-foreground">{t("services.duration")} </span>
                  {durationFor(tier)}
                </p>
              ) : null}
              {serviceMode === "virtual" ? (
                <p>
                  <span className="text-muted-foreground">{t("booking.reviewCountryTimezone")} </span>
                  {t(`web.country.${customerCountry}`)} · {customerTimezone}
                </p>
              ) : (
              <p>
                <span className="text-muted-foreground">{t("booking.reviewLocation")} </span>
                {composedServiceAddress()}, {city}
              </p>
              )}
              <p className="text-xs text-muted-foreground">{t("booking.pujariSharedLater")}</p>
              <div className="bg-primary/5 border border-orange-200 rounded-md p-3 text-xs space-y-1">
                <p className="font-medium">{cancellationPolicy?.title || t("booking.cancellationPolicy")}</p>
                {(cancellationPolicy?.points || []).map((p, i) => (
                  <p key={i}>
                    {p.title ? <strong>{p.title}: </strong> : null}
                    {refundPointBody(p.body)}
                  </p>
                ))}
                <p className="pt-1 font-medium">{t(refundDestinationKey(reviewRefundMethod))}</p>
              </div>
            </CardContent>
          </Card>

          <AddonOptionsCard />

          <Card>
            <CardContent className="p-6">
              <BookingTotalsSummary />
            </CardContent>
          </Card>
        </div>
      )}

      {currentStep === 4 && (
        <div className="space-y-4">
          <h3 className="text-xl font-semibold text-foreground">{t("booking.payment")}</h3>

          <Card>
            <CardContent className="p-6">
              <BookingTotalsSummary />
            </CardContent>
          </Card>

          {!isAuthenticated && !authLoading && (
            <Card className="border-orange-200 bg-primary/5">
              <CardContent className="p-6">
                <p className="mb-4 text-sm">{t("booking.loginToPayWallet")}</p>
                <Button
                  onClick={() =>
                    setLocation(
                      getLoginUrl({
                        role: "customer",
                        returnPath: typeof window !== "undefined" ? window.location.pathname + window.location.search : "/book",
                      })
                    )
                  }
                  className="bg-primary"
                >
                  <LogIn className="w-4 h-4 mr-2" /> {t("auth.signIn")}
                </Button>
              </CardContent>
            </Card>
          )}
          {isAuthenticated && (
            <Card>
              <CardContent className="p-6 space-y-4">
                {onlineEnabled && walletEnabled && (
                  <div className="space-y-2">
                    <Label className="text-sm font-medium">{t("pay.method")}</Label>
                    <RadioGroup
                      value={payMethod}
                      onValueChange={(v) => {
                        setPayMethod(v === "wallet" ? "wallet" : "cashfree");
                        setPayMethodChosen(true);
                      }}
                      className="gap-2"
                    >
                      <label className="flex cursor-pointer items-start gap-3 rounded-md border p-3">
                        <RadioGroupItem value="cashfree" id="pay-online" className="mt-0.5" />
                        <span>
                          <span className="block text-sm font-medium">{t("pay.online")}</span>
                          <span className="block text-xs text-muted-foreground">{t("pay.onlineHint")}</span>
                        </span>
                      </label>
                      <label className="flex cursor-pointer items-start gap-3 rounded-md border p-3">
                        <RadioGroupItem value="wallet" id="pay-wallet" className="mt-0.5" />
                        <span className="block text-sm font-medium">{t("pay.wallet")}</span>
                      </label>
                    </RadioGroup>
                  </div>
                )}
                {!walletEnabled && (
                  <div className="space-y-1">
                    <Label className="text-sm font-medium">{t("pay.method")}</Label>
                    <div className="rounded-md border p-3">
                      <span className="block text-sm font-medium">{t("pay.online")}</span>
                      <span className="block text-xs text-muted-foreground">{t("pay.onlineHint")}</span>
                    </div>
                  </div>
                )}
                {payMethod === "wallet" && (
                  <div className="flex justify-between text-sm">
                    <span>{t("customer.balance")}</span>
                    <span className="font-semibold">
                      ₹{((wallet?.balance || 0) / 100).toLocaleString("en-IN")}
                    </span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-lg">
                  <span>{t("booking.total")}</span>
                  <span className="text-primary">₹{(bill.totalAmount / 100).toLocaleString("en-IN")}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {payMethod === "cashfree"
                    ? t("pay.refundToOriginal")
                    : `${t("booking.walletPaidVia")} ${t("pay.refundToWallet")}`}
                </p>
                <div className="flex items-start gap-2 pt-2">
                  <Checkbox id="terms" checked={termsAccepted} onCheckedChange={(v) => setTermsAccepted(!!v)} />
                  <label htmlFor="terms" className="text-sm leading-snug">
                    {t("booking.agreeTermsPrefix")}{" "}
                    <button type="button" className="underline text-primary" onClick={() => setShowTerms(true)}>
                      {t("booking.termsAndCancellation")}
                    </button>
                  </label>
                </div>
                {serviceMode === "virtual" && (
                  <p className="text-sm">
                    {t("booking.meetingLink")}: {t("booking.meetingUnlockHint")}
                  </p>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      <div className="flex justify-between pt-4">
        <Button
          variant="outline"
          onClick={() => {
            if (currentStep === 1) {
              goBackOr(window.location.pathname.replace(/^\/book\//, "/services/"), setLocation);
              return;
            }
            setStep2Errors({});
            setCurrentStep((s) => (s - 1) as BookingStep);
          }}
        >
          <ChevronLeft className="w-4 h-4 mr-1" /> {t("common.back")}
        </Button>
        {currentStep < 4 ? (
          <Button
            // Lighter until a date and time are chosen; clicking it still says what is missing.
            className={cn(
              "bg-primary hover:bg-primary/90",
              currentStep === 2 && (!bookingDate || !bookingTime) && "opacity-60",
            )}
            onClick={handleNextStep}
            disabled={currentStep === 1 && serviceMode === "virtual" && vpnBlocked}
          >
            {t("common.next")} <ChevronRight className="w-4 h-4 ml-1" />
          </Button>
        ) : (
          isAuthenticated && (
            <Button
              className="bg-primary hover:bg-primary/90"
              disabled={submitting || !termsAccepted}
              onClick={handleSubmit}
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-1 animate-spin" /> {t("booking.processing")}
                </>
              ) : payMethod === "cashfree" ? (
                t("pay.payNow")
              ) : (
                t("booking.payWallet")
              )}
            </Button>
          )
        )}
      </div>
      <Dialog open={showTerms} onOpenChange={setShowTerms}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("booking.termsAndCancellation")}</DialogTitle>
          </DialogHeader>
          <div className="text-sm text-muted-foreground space-y-6">
            {[bookingTerms, cancellationPolicy].filter(Boolean).map((policy) => (
              <div key={policy!.slug} className="space-y-3">
                <h3 className="font-semibold text-foreground">{policy!.title}</h3>
                {policy!.points.map((p, i) => (
                  <div key={i}>
                    {p.title ? <p className="font-medium text-foreground">{p.title}</p> : null}
                    <p>{policy!.slug === "cancellation_policy" ? refundPointBody(p.body) : p.body}</p>
                  </div>
                ))}
                {policy!.slug === "cancellation_policy" && (
                  <p className="font-medium text-foreground">{t(refundDestinationKey(!walletEnabled ? "cashfree" : onlineEnabled ? payMethod : "wallet"))}</p>
                )}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      {/* No close-by-Escape: the unfinished booking is kept or dropped by one of the two buttons. */}
      <AlertDialog open={draftOffer != null}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("booking.draftTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {draftOffer
                ? t("booking.draftBody", {
                    date: formatDisplayDate(String(draftOffer.bookingDate || "")),
                    time: formatSlotTime(String(draftOffer.bookingTime || "")),
                  })
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={startOverDraft}>{t("booking.draftStartOver")}</AlertDialogCancel>
            <AlertDialogAction onClick={continueDraft}>{t("common.continue")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
