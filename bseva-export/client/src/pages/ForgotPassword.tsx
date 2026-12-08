import { useState } from "react";
import { Link } from "wouter";
import { CheckCircle2, KeyRound } from "lucide-react";
import Layout from "@/components/Layout";
import BSevaLogo from "@/components/BSevaLogo";
import PasswordInput from "@/components/PasswordInput";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  InlineError,
  InlineNotice,
  OtpCodeInput,
  ResendCodeButton,
  otpErrorMessage,
  useOtpSender,
} from "@/components/account/OtpParts";
import { forgotPassword, resetPassword, resetPasswordWithPhone } from "@/lib/compliance";
import { requestPhoneOtp } from "@/lib/api";
import { usePublicConfig } from "@/hooks/usePublicConfig";
import { useI18n } from "@/i18n/I18nProvider";

const GENERIC_SENT = "If an account exists for this email, we have sent a code.";
const GENERIC_SENT_WHATSAPP = "If an account uses this number, we have sent a code on WhatsApp.";
const MIN_PASSWORD = 8;

type Step = "email" | "reset" | "done";
type Channel = "email" | "widget";

export default function ForgotPasswordPage() {
  const { t } = useI18n();
  const { config } = usePublicConfig();
  // The code goes by the Super Admin's main channel (email, or WhatsApp through the MSG91 widget). With a fallback
  // set, "Didn't get the code?" switches to the other one.
  const mainChannel: Channel = config.otp_channel === "widget" ? "widget" : "email";
  const fallbackChannel: Channel | null =
    config.otp_fallback && config.otp_fallback !== mainChannel ? config.otp_fallback : null;
  const [onFallback, setOnFallback] = useState(false);
  const channel: Channel = onFallback && fallbackChannel ? fallbackChannel : mainChannel;
  const otherChannel: Channel | null = fallbackChannel ? (channel === mainChannel ? fallbackChannel : mainChannel) : null;
  const viaWhatsapp = channel === "widget";
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [requestToken, setRequestToken] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // One resend timer per channel, so switching to the fallback isn't blocked by the first channel's wait.
  const senders = { email: useOtpSender(), widget: useOtpSender() };
  const otp = senders[channel];
  const contact = viaWhatsapp ? phone.trim() : email.trim();

  async function sendCode() {
    if (viaWhatsapp) {
      const out = await otp.send(() => requestPhoneOtp(phone.trim(), "reset"));
      if (out) {
        setRequestToken(out.request_token);
        setNotice(out.message || GENERIC_SENT_WHATSAPP);
        setStep("reset");
      }
      return;
    }
    const out = await otp.send(() => forgotPassword(email.trim()));
    if (out) {
      setNotice(out.message || GENERIC_SENT);
      setStep("reset");
    }
  }

  function switchChannel() {
    setOnFallback((v) => !v);
    setCode("");
    setRequestToken("");
    setNotice(null);
    setError(null);
    setStep("email");
  }

  async function onEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    await sendCode();
  }

  async function onResetSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (code.length !== 6) {
      setError(viaWhatsapp ? "Enter the 6-digit code from WhatsApp." : "Enter the 6-digit code from the email.");
      return;
    }
    if (password.length < MIN_PASSWORD) {
      setError(`Your new password must be at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The passwords do not match.");
      return;
    }
    setPending(true);
    try {
      if (viaWhatsapp) await resetPasswordWithPhone(requestToken, code, password);
      else await resetPassword(email.trim(), code, password);
      setPassword("");
      setConfirm("");
      setCode("");
      setStep("done");
    } catch (err) {
      setError(otpErrorMessage(err, "Could not reset your password. Please try again."));
    } finally {
      setPending(false);
    }
  }

  const mismatch = confirm.length > 0 && password !== confirm;

  return (
    <Layout publicOnly>
      <div className="flex min-h-[70vh] items-center justify-center bg-gradient-to-b from-secondary/30 to-background px-4 py-16">
        <Card className="w-full max-w-md border-border shadow-lg">
          <CardHeader>
            <div className="mb-2 flex justify-center">
              <BSevaLogo variant="full" size="lg" />
            </div>
            <CardTitle className="text-center text-2xl text-foreground">Reset your password</CardTitle>
            <CardDescription className="text-center leading-relaxed">
              {step === "email"
                ? viaWhatsapp
                  ? "Enter the mobile number on your B-Seva account. We will send a 6-digit code on WhatsApp."
                  : "Enter the email address on your B-Seva account. We will email you a 6-digit code."
                : step === "reset"
                  ? viaWhatsapp
                    ? "Enter the code from WhatsApp and choose a new password."
                    : "Enter the code from the email and choose a new password."
                  : "Your password has been changed."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {step === "email" ? (
              <form className="space-y-4" onSubmit={onEmailSubmit}>
                {viaWhatsapp ? (
                  <div className="space-y-2">
                    <Label htmlFor="fp-phone">Mobile number</Label>
                    <Input
                      id="fp-phone"
                      type="tel"
                      inputMode="numeric"
                      placeholder="98765 43210"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      required
                      autoComplete="tel"
                      autoFocus
                    />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Label htmlFor="fp-email">Email</Label>
                    <Input
                      id="fp-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                      autoComplete="email"
                      autoFocus
                    />
                  </div>
                )}
                <InlineError message={otp.error} />
                <Button type="submit" className="w-full" disabled={otp.sending || otp.waiting || !contact}>
                  <KeyRound className="mr-2 h-4 w-4" />
                  {otp.sending ? "Sending…" : otp.waiting ? `Please wait ${otp.remaining} s` : "Send code"}
                </Button>
              </form>
            ) : null}

            {step === "reset" ? (
              <form className="space-y-4" onSubmit={onResetSubmit} autoComplete="off">
                <InlineNotice message={notice} />
                <p className="text-sm text-muted-foreground">
                  {viaWhatsapp ? "Mobile" : "Email"}: <strong className="text-foreground">{contact}</strong>{" "}
                  <button
                    type="button"
                    className="text-primary underline"
                    onClick={() => {
                      setStep("email");
                      setError(null);
                    }}
                  >
                    Change
                  </button>
                </p>
                <OtpCodeInput id="fp-code" value={code} onChange={setCode} />
                <div className="space-y-2">
                  <Label htmlFor="fp-new">New password</Label>
                  <PasswordInput
                    id="fp-new"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={MIN_PASSWORD}
                    autoComplete="new-password"
                  />
                  <p className="text-xs text-muted-foreground">At least {MIN_PASSWORD} characters.</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="fp-confirm">Confirm new password</Label>
                  <PasswordInput
                    id="fp-confirm"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    required
                    minLength={MIN_PASSWORD}
                    autoComplete="new-password"
                  />
                  {mismatch ? <p className="text-xs text-destructive">The passwords do not match.</p> : null}
                </div>
                <InlineError message={error || otp.error} />
                <Button type="submit" className="w-full" disabled={pending}>
                  {pending ? "Saving…" : "Reset password"}
                </Button>
                <div className="flex justify-end">
                  <ResendCodeButton remaining={otp.remaining} sending={otp.sending} onClick={() => void sendCode()} />
                </div>
                {otherChannel ? (
                  <div className="text-center">
                    <button type="button" className="text-sm text-primary hover:underline" onClick={switchChannel}>
                      {t(otherChannel === "email" ? "auth.otpFallbackEmail" : "auth.otpFallbackWhatsapp")}
                    </button>
                  </div>
                ) : null}
              </form>
            ) : null}

            {step === "done" ? (
              <div className="space-y-4 text-center">
                <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-600" aria-hidden />
                <p className="text-sm text-muted-foreground">
                  You have been signed out on all devices. Sign in with your new password.
                </p>
                <Button asChild className="w-full">
                  <Link href="/login">Back to login</Link>
                </Button>
              </div>
            ) : null}

            {step !== "done" ? (
              <p className="mt-6 text-center text-sm">
                <Link href="/login" className="text-muted-foreground hover:text-primary">
                  Back to login
                </Link>
              </p>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </Layout>
  );
}
