import { ApiError } from "@bseva/api-client";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { isEmail, isSixDigitCode, OtpCodeField } from "@/components/OtpCodeField";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ErrorBanner, Field, PrimaryButton, Screen } from "@/components/ui";
import { OTP_RESEND_SECONDS, PASSWORD_MIN, text } from "@/content/compliance";
import { useCountdown } from "@/hooks/useCountdown";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { useI18n } from "@/providers/I18nProvider";

type Step = "email" | "reset" | "done";
type Channel = "email" | "widget";

export default function ForgotPasswordScreen() {
  const params = useLocalSearchParams<{ email?: string }>();
  const router = useRouter();
  const { colors } = useAppTheme();
  const { t } = useI18n();
  const config = useQuery({ queryKey: ["public-config"], queryFn: () => apiClient.publicConfig() });
  // The code goes by the Super Admin's main channel (email, or WhatsApp through the MSG91 widget); with a fallback
  // set, "Didn't get the code?" switches to the other one.
  const mainChannel: Channel = config.data?.otp_channel === "widget" ? "widget" : "email";
  const fb = config.data?.otp_fallback;
  const fallbackChannel: Channel | null = (fb === "widget" || fb === "email") && fb !== mainChannel ? fb : null;
  const [onFallback, setOnFallback] = useState(false);
  const channel: Channel = onFallback && fallbackChannel ? fallbackChannel : mainChannel;
  const otherChannel: Channel | null = fallbackChannel ? (channel === mainChannel ? fallbackChannel : mainChannel) : null;
  const viaWhatsapp = channel === "widget";
  const [phone, setPhone] = useState("");
  const [requestToken, setRequestToken] = useState("");
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState(typeof params.email === "string" && isEmail(params.email) ? params.email : "");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  // One resend timer per channel, so switching to the fallback isn't blocked by the first channel's wait.
  const resendEmail = useCountdown();
  const resendWhatsapp = useCountdown();
  const resend = viaWhatsapp ? resendWhatsapp : resendEmail;
  const phone10 = phone.replace(/\D/g, "").slice(-10);

  async function sendCode(): Promise<boolean> {
    setError(null);
    if (viaWhatsapp ? phone10.length !== 10 : !isEmail(email)) {
      setError(viaWhatsapp ? text.enterPhone : text.enterEmail);
      return false;
    }
    setSending(true);
    try {
      if (viaWhatsapp) {
        const out = await apiClient.requestPhoneOtp({ phone: phone10, purpose: "reset" });
        setRequestToken(out.request_token);
        setNotice(out?.message || text.forgotGenericWhatsapp);
      } else {
        const out = await apiClient.forgotPassword(email.trim().toLowerCase());
        setNotice(out?.message || text.forgotGeneric);
      }
      resend.start(OTP_RESEND_SECONDS);
      return true;
    } catch (e: unknown) {
      // A 429 carries the same generic wording for any email; show it as returned.
      if (e instanceof ApiError && e.status === 429) {
        setError(e.message || text.somethingWrong);
        resend.start(OTP_RESEND_SECONDS);
        return false;
      }
      setError(e instanceof ApiError && e.code === "NETWORK" ? e.message : text.somethingWrong);
      return false;
    } finally {
      setSending(false);
    }
  }

  async function submitReset() {
    setError(null);
    if (!isSixDigitCode(code)) return setError(text.enterCode);
    if (password.length < PASSWORD_MIN) return setError(text.passwordTooShort);
    if (password !== confirm) return setError(text.passwordsDontMatch);
    setBusy(true);
    try {
      if (viaWhatsapp) await apiClient.resetPasswordWithPhone({ request_token: requestToken, code: code.trim(), new_password: password });
      else await apiClient.resetPassword({ email: email.trim().toLowerCase(), code: code.trim(), new_password: password });
      setStep("done");
    } catch (e: unknown) {
      if (e instanceof ApiError && (e.code === "INVALID_CODE" || e.code === "INVALID_OTP" || e.status === 400 || e.status === 401))
        setError(text.invalidCode);
      else if (e instanceof ApiError && (e.status === 429 || e.code === "NETWORK")) setError(e.message);
      else setError(text.somethingWrong);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <ScreenHeader title={text.forgotTitle} back />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 20 }} keyboardShouldPersistTaps="handled">
          <Card style={{ gap: 14 }}>
            {step === "email" ? (
              <>
                <AppText color={colors.mutedForeground} style={{ lineHeight: 22 }}>
                  {viaWhatsapp ? text.forgotIntroWhatsapp : text.forgotIntro}
                </AppText>
                <ErrorBanner message={error} />
                {viaWhatsapp ? (
                  <Field
                    label={text.mobileNumber}
                    value={phone}
                    onChangeText={setPhone}
                    keyboardType="phone-pad"
                    autoComplete="tel"
                    placeholder="98765 43210"
                  />
                ) : (
                  <Field
                    label={text.email}
                    value={email}
                    onChangeText={setEmail}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    autoComplete="email"
                  />
                )}
                <PrimaryButton
                  title={sending ? text.sending : text.sendCode}
                  loading={sending}
                  onPress={async () => {
                    if (await sendCode()) setStep("reset");
                  }}
                />
              </>
            ) : null}

            {step === "reset" ? (
              <>
                {notice ? (
                  <AppText color={colors.mutedForeground} style={{ lineHeight: 22 }}>
                    {notice}
                  </AppText>
                ) : null}
                <AppText variant="small" color={colors.mutedForeground}>
                  {viaWhatsapp ? phone10 : email.trim()}
                </AppText>
                <ErrorBanner message={error} />
                <OtpCodeField
                  value={code}
                  onChange={setCode}
                  resendLeft={resend.left}
                  resending={sending}
                  onResend={() => void sendCode()}
                />
                <Field label={text.newPassword} value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" />
                <Field label={text.confirmPassword} value={confirm} onChangeText={setConfirm} secureTextEntry autoComplete="new-password" />
                <PrimaryButton title={busy ? text.resetting : text.resetPassword} loading={busy} onPress={submitReset} />
                {otherChannel ? (
                  <Pressable
                    hitSlop={8}
                    style={{ alignSelf: "center" }}
                    disabled={busy}
                    onPress={() => {
                      setOnFallback((v) => !v);
                      setCode("");
                      setRequestToken("");
                      setNotice(null);
                      setError(null);
                      setStep("email");
                    }}
                  >
                    <AppText variant="small" color={colors.primary} style={{ fontWeight: "700", textAlign: "center" }}>
                      {t(otherChannel === "email" ? "auth.otpFallbackEmail" : "auth.otpFallbackWhatsapp")}
                    </AppText>
                  </Pressable>
                ) : null}
                <PrimaryButton
                  title={viaWhatsapp ? text.changePhone : text.changeEmail}
                  variant="ghost"
                  disabled={busy}
                  onPress={() => {
                    setStep("email");
                    setCode("");
                    setError(null);
                  }}
                />
              </>
            ) : null}

            {step === "done" ? (
              <View style={{ gap: 14 }}>
                <AppText style={{ lineHeight: 22 }}>{text.resetDone}</AppText>
                <PrimaryButton title={text.backToSignIn} onPress={() => (router.canGoBack() ? router.back() : router.replace("/login"))} />
              </View>
            ) : null}
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
      <SafeAreaView edges={["bottom"]} />
    </Screen>
  );
}
