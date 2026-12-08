import { useEffect, useState } from "react";
import { MessageCircle, Mail } from "lucide-react";
import { errorKeyForCode } from "@bseva/locales";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  loginWithEmailOtp,
  loginWithPhoneOtp,
  requestEmailLoginOtp,
  requestPhoneOtp,
  type AuthUser,
  type OtpLoginChannel,
} from "@/lib/api";
import { useI18n } from "@/i18n/I18nProvider";

const RESEND_SECONDS = 60;

/**
 * Two-step code sign-in: email, or the registered mobile on WhatsApp through the MSG91 OTP widget (sent by the
 * server). The server answers the same whether or not the contact has an account.
 */
export default function OtpLoginForm({
  channel,
  portal,
  onDone,
  fallback,
  onUseFallback,
}: {
  channel: OtpLoginChannel;
  portal?: "customer" | "pujari";
  onDone: (user: AuthUser) => Promise<void> | void;
  /** The other channel the Super Admin allows when a code doesn't arrive (shown once a code was sent). */
  fallback?: OtpLoginChannel | null;
  onUseFallback?: () => void;
}) {
  const { t } = useI18n();
  const [contact, setContact] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [requestToken, setRequestToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const isEmail = channel === "email";

  useEffect(() => {
    setContact("");
    setCode("");
    setSent(false);
    setRequestToken("");
    setSecondsLeft(0);
  }, [channel]);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = window.setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [secondsLeft]);

  function showError(err: unknown) {
    const key = errorKeyForCode((err as { code?: string })?.code);
    toast.error(key ? t(key) : (err as Error)?.message || t("errors.loginFailed"));
  }

  async function send() {
    if (!contact.trim()) return;
    setBusy(true);
    try {
      if (isEmail) {
        const out = await requestEmailLoginOtp(contact.trim());
        toast.success(out.message || t("auth.otpSent"));
      } else {
        const out = await requestPhoneOtp(contact.trim(), "login", portal ? { portal } : {});
        setRequestToken(out.request_token);
        toast.success(out.message || t("auth.otpSent"));
      }
      setSent(true);
      setCode("");
      setSecondsLeft(RESEND_SECONDS);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (!sent) {
      await send();
      return;
    }
    setBusy(true);
    try {
      const out = isEmail ? await loginWithEmailOtp(contact.trim(), code.trim()) : await loginWithPhoneOtp(requestToken, code.trim());
      await onDone(out.user);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  const Icon = isEmail ? Mail : MessageCircle;
  return (
    <form className="space-y-4" onSubmit={verify} autoComplete="off">
      <div className="space-y-2">
        <Label htmlFor="otp-contact">{isEmail ? t("auth.email") : t("auth.phone")}</Label>
        <div className="flex gap-2">
          <Input
            id="otp-contact"
            type={isEmail ? "email" : "tel"}
            inputMode={isEmail ? "email" : "numeric"}
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            placeholder={isEmail ? "name@example.com" : "98765 43210"}
            disabled={sent}
            required
          />
          {sent ? (
            <Button type="button" variant="outline" onClick={() => setSent(false)} disabled={busy}>
              {t("auth.changeContact")}
            </Button>
          ) : null}
        </div>
      </div>
      {sent ? (
        <div className="space-y-2">
          <Label htmlFor="otp-code">{t("auth.otp")}</Label>
          <Input
            id="otp-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            required
            autoFocus
          />
          <div className="text-right">
            <button
              type="button"
              className="text-sm text-primary hover:underline disabled:text-muted-foreground disabled:no-underline"
              onClick={() => void send()}
              disabled={busy || secondsLeft > 0}
            >
              {secondsLeft > 0 ? t("auth.resendIn", { seconds: secondsLeft }) : t("auth.resendOtp")}
            </button>
          </div>
          {fallback && fallback !== channel && onUseFallback ? (
            <div className="text-center">
              <button type="button" className="text-sm text-primary hover:underline" onClick={onUseFallback} disabled={busy}>
                {t(fallback === "email" ? "auth.otpFallbackEmail" : "auth.otpFallbackWhatsapp")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      <Button type="submit" className="w-full bg-primary text-primary-foreground hover:bg-primary/90" disabled={busy}>
        <Icon className="mr-2 h-4 w-4" aria-hidden="true" />
        {sent ? (busy ? t("auth.loggingIn") : t("auth.verifyOtp")) : t("auth.sendOtp")}
      </Button>
    </form>
  );
}
