import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

export type PublicConfig = {
  virtual_puja_enabled: boolean;
  /** News shows on the website only while this is true. */
  news_live?: boolean;
  service_area_unavailable_heading?: string;
  service_area_unavailable_description?: string;
  /** Admin wording for the pujari booking note when the customer arranges the samagri. Blank = translated default. */
  pujari_customer_arranges_samagri_text?: string;
  customer_timezones?: { id: string; label: string }[];
  /** Puja time slots on the booking and reschedule screens (admin setting). Missing = older API: the defaults. */
  booking_slots?: { start: string; end: string; minutes: number };
  bseva_whatsapp_number: string;
  support_phone?: string;
  support_email?: string;
  pujari_full_booking_details_before_hours: number;
  puja_start_otp_before_minutes: number;
  /** Which forms show the self-hosted image CAPTCHA. Contact Us and Custom Puja are always true; the other
   *  four are the Super Admin switches as the server enforces them right now. */
  captcha?: {
    contact: boolean;
    custom_puja: boolean;
    customer_register: boolean;
    pujari_register: boolean;
    customer_login: boolean;
    pujari_login: boolean;
  };
  /** Where registration and "sign in with a code" send the code (Super Admin choice). "widget" = WhatsApp through
   *  the MSG91 OTP widget. Password sign-in is always available. Missing = older API: email. */
  otp_channel?: "email" | "whatsapp" | "sms" | "widget";
  /** Second channel offered when a code doesn't arrive on `otp_channel` ("Send by email instead" and vice versa).
   *  null or missing: no fallback. */
  otp_fallback?: "email" | "widget" | null;
  /** Super Admin switch: customers and pujaris may also sign in with a code on `otp_channel`. Off (or missing)
   *  means password sign-in only. Registration codes are not affected. */
  login_code?: boolean;
  customer_cancel_fee_over_48h_percent?: number;
  customer_cancel_fee_24_48h_percent?: number;
  customer_cancel_fee_under_24h_percent?: number;
  customer_cancel_min_hours?: number;
  email_from_contact: string;
  email_from_support: string;
};

const DEFAULTS: PublicConfig = {
  virtual_puja_enabled: false,
  service_area_unavailable_heading: "",
  service_area_unavailable_description: "",
  bseva_whatsapp_number: "919014654994",
  pujari_full_booking_details_before_hours: 20,
  puja_start_otp_before_minutes: 15,
  email_from_contact: "contact@b-seva.com",
  email_from_support: "support@b-seva.com",
};

/** Digits-only WhatsApp / phone number for wa.me and tel: links. */
export function whatsappDigits(raw?: string | null) {
  const d = String(raw || DEFAULTS.bseva_whatsapp_number).replace(/\D/g, "");
  if (d.length === 10) return `91${d}`;
  return d || DEFAULTS.bseva_whatsapp_number;
}

export function whatsappDisplay(raw?: string | null) {
  const d = whatsappDigits(raw);
  if (d.length === 12 && d.startsWith("91")) {
    return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  }
  if (d.length === 10) return `+91 ${d.slice(0, 5)} ${d.slice(5)}`;
  return d.startsWith("+") ? d : `+${d}`;
}

export function whatsappHref(raw?: string | null) {
  return `https://wa.me/${whatsappDigits(raw)}`;
}

export function telHref(raw?: string | null) {
  return `tel:+${whatsappDigits(raw)}`;
}

let cached: PublicConfig | null = null;
let inflight: Promise<PublicConfig> | null = null;

async function fetchPublicConfig(): Promise<PublicConfig> {
  if (cached) return cached;
  if (!inflight) {
    inflight = api<Partial<PublicConfig>>("/config/public")
      .then((data) => {
        cached = { ...DEFAULTS, ...data };
        return cached;
      })
      .catch(() => {
        cached = { ...DEFAULTS };
        return cached;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export function usePublicConfig() {
  const [config, setConfig] = useState<PublicConfig>(cached || DEFAULTS);
  const [loading, setLoading] = useState(!cached);

  const reload = useCallback(async () => {
    cached = null;
    setLoading(true);
    const next = await fetchPublicConfig();
    setConfig(next);
    setLoading(false);
    return next;
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchPublicConfig().then((next) => {
      if (!cancelled) {
        setConfig(next);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return { config, loading, reload };
}
