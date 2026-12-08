import Layout from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import PasswordInput, { passwordStrengthOk } from "@/components/PasswordInput";
import { LegalInlineLink } from "@/components/LegalModal";
import { api, registerApi, requestPhoneOtp } from "@/lib/api";
import { REGISTRATION_CONSENT_LABEL, TERMS_VERSION, PRIVACY_VERSION } from "@/lib/legal";
import { useI18n } from "@/i18n/I18nProvider";
import { PREFERRED_LANGUAGES, uiLangFromPreferred, type PreferredLang } from "@/lib/languages";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { safeReturnUrl } from "@/const";
import { usePublicConfig } from "@/hooks/usePublicConfig";
import { CaptchaField, isCaptchaError, type CaptchaHandle } from "@/components/BotProtection";
import { useAuth } from "@/_core/hooks/useAuth";
import BSevaLogo from "@/components/BSevaLogo";

import PhoneWithCountryCode from "@/components/PhoneWithCountryCode";
import PersonNameFields from "@/components/PersonNameFields";
import { composeDisplayName, validatePersonNameParts, type PersonNameParts } from "@/lib/personName";
import { toE164, validatePhoneNational } from "@/lib/phone";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// The server sends the real validity; it allows a new code 60 seconds after the last one.
const OTP_RESEND_AFTER_SEC = 60;

function formatMmSs(totalSec: number) {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export default function Register() {
  const { t, lang, setLang } = useI18n();
  const { refresh } = useAuth();
  const { config: publicConfig } = usePublicConfig();
  const [, setLocation] = useLocation();
  const search = typeof window !== "undefined" ? window.location.search : "";
  const params = new URLSearchParams(search);
  const roleHint = params.get("role");
  const returnUrl = safeReturnUrl(params.get("returnUrl"));
  // Role comes from URL / header navigation — no in-form Customer↔Pujari switcher
  const accountType: "customer" | "pujari" = roleHint === "pujari" ? "pujari" : "customer";
  // Super Admin switch for this account type (Settings > CAPTCHA); also shown if the server asks for it.
  const [captchaAsked, setCaptchaAsked] = useState(false);
  const otpCaptchaEnabled = captchaAsked || Boolean(publicConfig.captcha?.[`${accountType}_register`]);
  // Super Admin choice: the sign-up code goes to the email, or on WhatsApp to the phone (MSG91 OTP widget).
  const mainOnWhatsapp = publicConfig.otp_channel === "widget";
  // Optional fallback the Super Admin allows when the code doesn't arrive (WhatsApp <-> email).
  const fallbackChannel = publicConfig.otp_fallback ?? null;
  const hasFallback = fallbackChannel !== null && fallbackChannel !== (mainOnWhatsapp ? "widget" : "email");
  const [onFallback, setOnFallback] = useState(false);
  const codeOnWhatsapp = hasFallback && onFallback ? fallbackChannel === "widget" : mainOnWhatsapp;
  const [name, setName] = useState("");
  const [pujariName, setPujariName] = useState<PersonNameParts>({
    first_name: "",
    middle_name: "",
    last_name: "",
  });
  const [nameErrors, setNameErrors] = useState<Partial<Record<keyof PersonNameParts, string>>>({});
  const [email, setEmail] = useState("");
  const [countryCode, setCountryCode] = useState("+91");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpMessage, setOtpMessage] = useState("");
  const [otpExpiresAt, setOtpExpiresAt] = useState<number | null>(null);
  const [otpSecondsLeft, setOtpSecondsLeft] = useState(0);
  const [otpSending, setOtpSending] = useState(false);
  const [phoneOtpToken, setPhoneOtpToken] = useState("");
  const [consent, setConsent] = useState(false);
  const [pending, setPending] = useState(false);
  const [referralCode, setReferralCode] = useState(() => {
    const fromUrl =
      params.get("referral_code")?.trim() ||
      params.get("ref")?.trim() ||
      "";
    return fromUrl;
  });
  const [language, setLanguage] = useState<PreferredLang>(lang);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; phone?: string; otp?: string }>({});
  const [otpWindowSec, setOtpWindowSec] = useState(5 * 60);
  const otpCaptchaRef = useRef<CaptchaHandle>(null);

  const otpExpired = otpSent && otpSecondsLeft <= 0;
  const canResendOtp = !otpSending && (!otpSent || otpSecondsLeft <= otpWindowSec - OTP_RESEND_AFTER_SEC);

  useEffect(() => {
    if (!otpExpiresAt) {
      setOtpSecondsLeft(0);
      return;
    }
    const tick = () => {
      const left = Math.max(0, Math.ceil((otpExpiresAt - Date.now()) / 1000));
      setOtpSecondsLeft(left);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [otpExpiresAt]);

  const phoneDigits = useMemo(() => phone.replace(/\D/g, ""), [phone]);

  function validateContactFields() {
    const next: { email?: string; phone?: string } = {};
    const emailNorm = email.trim().toLowerCase();
    if (!EMAIL_RE.test(emailNorm)) {
      next.email = "Enter a valid email address";
    }
    const phoneErr = validatePhoneNational(countryCode, phoneDigits);
    if (phoneErr) next.phone = phoneErr;
    setFieldErrors((prev) => ({ ...prev, ...next, otp: prev.otp }));
    return { ok: Object.keys(next).length === 0, emailNorm, errors: next };
  }

  async function sendOtp(viaWhatsapp?: boolean) {
    const whatsapp = viaWhatsapp ?? codeOnWhatsapp;
    const { ok, emailNorm, errors } = validateContactFields();
    if (!ok) {
      toast.error(errors.email || errors.phone || "Fix the highlighted fields");
      return;
    }
    if (otpCaptchaEnabled && !otpCaptchaRef.current?.values().captcha_answer) {
      toast.error("Please type the characters shown in the security image.");
      return;
    }
    setOtpSending(true);
    try {
      const phoneE164 = toE164(countryCode, phoneDigits);
      if (whatsapp) {
        const sent = await requestPhoneOtp(phoneE164, "register", {
          account_type: accountType,
          ...(otpCaptchaEnabled ? otpCaptchaRef.current?.values() : {}),
        });
        const mins = sent.expires_in_minutes ?? 15;
        setPhoneOtpToken(sent.request_token);
        setOtpWindowSec(mins * 60);
        setOtpSent(true);
        setOtpExpiresAt(Date.now() + mins * 60 * 1000);
        // Name the number, like the email message names the address, so a typo is easy to spot.
        const sentTo = `${countryCode} ${phoneDigits.length === 10 ? `${phoneDigits.slice(0, 5)} ${phoneDigits.slice(5)}` : phoneDigits}`;
        setOtpMessage(t("auth.otpSentToWhatsapp", { phone: sentTo, mins }));
        setFieldErrors((prev) => ({ ...prev, otp: undefined }));
        toast.success(`Code sent on WhatsApp to ${sentTo}.`);
        return;
      }
      const out = await api<{
        ok: boolean;
        message?: string;
        expires_in_minutes?: number;
        email?: string;
        dev_hint?: string;
      }>("/auth/otp/request", {
        method: "POST",
        body: JSON.stringify({
          phone: phoneE164,
          email: emailNorm,
          purpose: "register",
          account_type: accountType,
          ...(otpCaptchaEnabled ? otpCaptchaRef.current?.values() : {}),
        }),
      });
      const mins = out.expires_in_minutes ?? 5;
      setOtpWindowSec(mins * 60);
      const sentTo = out.email || emailNorm;
      setOtpSent(true);
      setOtpExpiresAt(Date.now() + mins * 60 * 1000);
      setOtpMessage(
        out.message ||
          `OTP sent to ${sentTo}. Valid for ${mins} minutes — enter it below before the timer ends.`
      );
      setFieldErrors((prev) => ({ ...prev, otp: undefined }));
      toast.success(out.message || `OTP sent to ${sentTo}. Valid for ${mins} minutes.`);
      if (out.dev_hint) {
        toast.message(`Dev hint: ${out.dev_hint}`);
      }
    } catch (err: any) {
      if (isCaptchaError(err?.code)) setCaptchaAsked(true);
      toast.error(err.message || "Could not send OTP");
    } finally {
      // Each CAPTCHA image works once.
      if (otpCaptchaEnabled) otpCaptchaRef.current?.refresh();
      setOtpSending(false);
    }
  }

  /** "Didn't get the code?": switch to the other allowed channel and send the code there (the CAPTCHA, when on,
   *  needs a fresh answer first, so then the user presses Send). */
  function switchOtpChannel() {
    const next = !onFallback;
    const nextWhatsapp = next ? fallbackChannel === "widget" : mainOnWhatsapp;
    setOnFallback(next);
    setOtp("");
    setOtpSent(false);
    setOtpMessage("");
    setOtpExpiresAt(null);
    setPhoneOtpToken("");
    setFieldErrors((prev) => ({ ...prev, otp: undefined }));
    if (!otpCaptchaEnabled) void sendOtp(nextWhatsapp);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const { ok, emailNorm, errors } = validateContactFields();
    if (!ok) {
      toast.error(errors.email || errors.phone || "Fix the highlighted fields");
      return;
    }
    if (password !== confirmPassword) {
      toast.error("Password and confirmation do not match");
      return;
    }
    if (!passwordStrengthOk(password)) {
      toast.error("Password must be at least 8 characters and include letters and numbers");
      return;
    }
    if (!consent) {
      toast.error("You must accept the Terms & Conditions and Privacy Policy");
      return;
    }
    if (!otpSent) {
      toast.error(codeOnWhatsapp ? "Send the code on WhatsApp first" : "Send the OTP to your email first");
      return;
    }
    if (otpExpired) {
      toast.error("OTP expired. Please send a new code.");
      return;
    }
    if (!otp.trim()) {
      setFieldErrors((prev) => ({ ...prev, otp: "Enter the verification code" }));
      toast.error(codeOnWhatsapp ? "Enter the code sent on WhatsApp" : "Enter the verification code sent to your email");
      return;
    }
    if (accountType === "pujari") {
      const nErrs = validatePersonNameParts(pujariName, { minLastLength: 3 });
      if (Object.keys(nErrs).length) {
        setNameErrors(nErrs);
        toast.error(Object.values(nErrs)[0]);
        return;
      }
      setNameErrors({});
    }

    setPending(true);
    try {
      const phoneE164 = toE164(countryCode, phoneDigits);
      const displayName =
        accountType === "pujari"
          ? composeDisplayName({
              first_name: pujariName.first_name.trim(),
              middle_name: pujariName.middle_name.trim(),
              last_name: pujariName.last_name.trim(),
            })
          : name.trim();
      await registerApi({
        account_type: accountType,
        name: displayName,
        ...(accountType === "pujari"
          ? {
              first_name: pujariName.first_name.trim(),
              middle_name: pujariName.middle_name.trim() || undefined,
              last_name: pujariName.last_name.trim(),
            }
          : {}),
        email: emailNorm,
        phone: phoneE164,
        password,
        otp: otp.trim(),
        ...(codeOnWhatsapp && phoneOtpToken ? { phone_otp_token: phoneOtpToken } : {}),
        language,
        calendar_preference: "solar",
        // Service level is assigned by Admin only — not chosen at registration
        registration_consent: true,
        terms_version: TERMS_VERSION,
        privacy_version: PRIVACY_VERSION,
        referral_code: referralCode.trim() || undefined,
      });
      // Must refresh AuthContext — otherwise a previous session's user stays mounted
      // and the portal keeps showing that account's bookings/name.
      await refresh();
      setLang(uiLangFromPreferred(language));
      toast.success(
        accountType === "pujari"
          ? `Welcome, ${displayName}. Complete your profile details next.`
          : `Welcome, ${displayName}. You can add your address after signing in.`,
      );
      if (returnUrl && accountType === "customer") {
        setLocation(returnUrl);
      } else {
        setLocation(accountType === "pujari" ? "/pujari/onboarding" : "/customer/profile?tab=address");
      }
    } catch (err: any) {
      toast.error(err.message || "Registration failed");
    } finally {
      setPending(false);
    }
  }

  const loginHref = accountType === "pujari" ? "/login?role=pujari" : "/login?role=customer";

  return (
    <Layout publicOnly>
      <div className="min-h-[70vh] py-12 px-4">
        <Card className="w-full max-w-lg mx-auto border-border shadow-lg">
          <CardHeader>
            <div className="flex justify-center mb-2">
              <BSevaLogo variant="full" size="lg" />
            </div>
            <CardTitle className="text-2xl text-foreground text-center">
              {accountType === "pujari" ? "Create Your Pujari Account" : "Create Your Customer Account"}
            </CardTitle>
            <CardDescription className="leading-relaxed text-pretty text-center">
              {accountType === "pujari"
                ? t("auth.pujariRegisterDescription")
                : t("auth.customerRegisterDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-6" onSubmit={onSubmit} autoComplete="off" noValidate>
              <div className="grid md:grid-cols-2 gap-4">
                {accountType === "pujari" ? (
                  <div className="md:col-span-2">
                    <PersonNameFields
                      lastNameMinLength={3}
                      value={pujariName}
                      onChange={(next) => {
                        setPujariName(next);
                        setNameErrors({});
                      }}
                      errors={nameErrors}
                    />
                    <p className="text-xs text-muted-foreground mt-2">
                      First and last name (min 3 letters each) are saved to your profile. Photo, Gotra, and other
                      details are added on the next screen — not repeated here.
                    </p>
                  </div>
                ) : (
                  <div className="md:col-span-2 space-y-2">
                    <Label>Full Name <span className="text-destructive">*</span></Label>
                    <Input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                      autoComplete="off"
                      name="bseva-reg-name"
                    />
                  </div>
                )}
                <div className="space-y-2">
                  <Label>Email <span className="text-destructive">*</span></Label>
                  <Input
                    type="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setFieldErrors((prev) => ({ ...prev, email: undefined }));
                    }}
                    required
                    autoComplete="off"
                    name="bseva-reg-email"
                    aria-invalid={!!fieldErrors.email}
                  />
                  {fieldErrors.email && <p className="text-xs text-destructive">{fieldErrors.email}</p>}
                </div>
                <PhoneWithCountryCode
                  label="Phone"
                  required
                  countryCode={countryCode}
                  national={phone}
                  error={fieldErrors.phone}
                  onCountryCodeChange={(code) => {
                    setCountryCode(code);
                    setPhone((prev) => prev.slice(0, code === "+91" ? 10 : 12));
                    setFieldErrors((prev) => ({ ...prev, phone: undefined }));
                  }}
                  onNationalChange={(digits) => {
                    setPhone(digits);
                    setFieldErrors((prev) => ({ ...prev, phone: undefined }));
                  }}
                />
                <div className="space-y-2">
                  <Label>Password <span className="text-destructive">*</span></Label>
                  <PasswordInput
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    minLength={8}
                    required
                    autoComplete="new-password"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Confirm Password <span className="text-destructive">*</span></Label>
                  <PasswordInput
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    minLength={8}
                    required
                    autoComplete="new-password"
                  />
                </div>
                <div className="md:col-span-2 space-y-2">
                  <Label>Preferred Language</Label>
                  <select
                    className="w-full h-10 rounded-md border px-2 text-sm"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value as PreferredLang)}
                  >
                    {PREFERRED_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground">
                    We will show the site and send notifications in this language.
                  </p>
                </div>
              </div>
              <div className="space-y-2">
                <Label>{t(codeOnWhatsapp ? "auth.whatsappOtp.label" : "auth.emailOtp.label")} <span className="text-destructive">*</span></Label>
                <p className="text-xs text-muted-foreground">{t(codeOnWhatsapp ? "auth.whatsappOtp.help" : "auth.emailOtp.help")}</p>
                <div className="flex gap-2">
                  <Input
                    value={otp}
                    onChange={(e) => {
                      setOtp(e.target.value.replace(/\D/g, "").slice(0, 8));
                      setFieldErrors((prev) => ({ ...prev, otp: undefined }));
                    }}
                    placeholder={t("auth.emailOtp.placeholder")}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    aria-invalid={!!fieldErrors.otp}
                  />
                  <Button type="button" variant="secondary" disabled={!canResendOtp} onClick={() => void sendOtp()}>
                    {otpSending ? "Sending…" : otpSent ? "Resend" : t(codeOnWhatsapp ? "auth.whatsappOtp.send" : "auth.emailOtp.send")}
                  </Button>
                </div>
                {otpCaptchaEnabled ? <CaptchaField ref={otpCaptchaRef} purpose="register" disabled={otpSending} /> : null}
                {otpSent && hasFallback ? (
                  <button
                    type="button"
                    className="text-sm text-primary hover:underline disabled:text-muted-foreground"
                    onClick={switchOtpChannel}
                    disabled={otpSending}
                  >
                    {t(codeOnWhatsapp ? "auth.otpFallbackEmail" : "auth.otpFallbackWhatsapp")}
                  </button>
                ) : null}
                {fieldErrors.otp && <p className="text-xs text-destructive">{fieldErrors.otp}</p>}
                {otpSent && otpMessage && (
                  <div
                    className={`rounded-md border px-3 py-2 text-sm ${
                      otpExpired
                        ? "border-destructive/40 bg-destructive/5 text-destructive"
                        : "border-emerald-200 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-100"
                    }`}
                  >
                    <p>{otpExpired ? "OTP expired. Click Resend to get a new code." : otpMessage}</p>
                    {!otpExpired && (
                      <p className="mt-1 font-semibold tabular-nums">Time remaining: {formatMmSs(otpSecondsLeft)}</p>
                    )}
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <Label>
                  {t("rewards.codeLabel")} ({t("common.optional")})
                </Label>
                <Input
                  value={referralCode}
                  onChange={(e) => setReferralCode(e.target.value)}
                  placeholder="CUST1234-RC / PUJARI1234-RC"
                  autoComplete="off"
                />
              </div>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={consent} onCheckedChange={(v) => setConsent(!!v)} className="mt-0.5" />
                <span>
                  {REGISTRATION_CONSENT_LABEL}{" "}
                  <LegalInlineLink kind="terms">Terms & Conditions</LegalInlineLink> and{" "}
                  <LegalInlineLink kind="privacy">Privacy Policy</LegalInlineLink>.
                </span>
              </label>
              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? "Creating account…" : "Create Account"}
              </Button>
              <p className="text-sm text-center text-muted-foreground">
                Already registered?{" "}
                <Link href={loginHref} className="text-primary font-semibold hover:underline">
                  {t("auth.login")}
                </Link>
              </p>
            </form>
          </CardContent>
        </Card>
      </div>
    </Layout>
  );
}
