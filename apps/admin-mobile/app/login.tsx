import { isAdminRole } from "@bseva/config";
import { loginSchema } from "@bseva/validation";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import { AppText, Card, ErrorBanner, Field, PrimaryButton, Screen } from "@/components/ui";
import { BrandLockup } from "@/components/BrandLockup";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useAuth } from "@/providers/AuthProvider";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import {
  BiometricRefused,
  biometricSupport,
  forgetBiometricIfOtherUser,
  isBiometricOn,
  markBiometricOffered,
  signInWithBiometric,
  turnOnBiometric,
  wasBiometricOffered,
} from "@/services/biometric";
import { useAppTheme } from "@/theme/ThemeContext";

export default function AdminLogin() {
  const { refresh, rejectedReason } = useAuth();
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [challenge, setChallenge] = useState<{ token: string; emailHint: string } | null>(null);
  const [otp, setOtp] = useState("");
  const [bioLabel, setBioLabel] = useState("Face ID");
  const [bioOn, setBioOn] = useState(false);
  const [bioAvailable, setBioAvailable] = useState(false);
  const autoPrompted = useRef(false);

  useEffect(() => {
    void (async () => {
      const support = await biometricSupport();
      setBioLabel(support.label);
      setBioAvailable(support.available);
      const on = support.available && (await isBiometricOn());
      setBioOn(on);
      // Phone already trusted: ask for Face ID / fingerprint straight away (once per visit to this screen).
      if (on && !autoPrompted.current) {
        autoPrompted.current = true;
        void onBiometric(support.label);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** After a password sign-in, offer once to use Face ID / fingerprint next time (only on phones that have it). */
  async function offerBiometric() {
    if (!bioAvailable || (await isBiometricOn()) || (await wasBiometricOffered())) return;
    const yes = await new Promise<boolean>((resolve) =>
      Alert.alert(
        `Use ${bioLabel} next time?`,
        `Sign in to B-Seva Admin with ${bioLabel} on this phone instead of your password and code.`,
        [
          { text: "Not now", style: "cancel", onPress: () => resolve(false) },
          { text: `Turn on ${bioLabel}`, onPress: () => resolve(true) },
        ],
      ),
    );
    await markBiometricOffered();
    if (!yes) return;
    try {
      await turnOnBiometric(bioLabel);
    } catch (e: unknown) {
      Alert.alert(`${bioLabel} not turned on`, e instanceof Error ? e.message : "Please try again from More.");
    }
  }

  async function enter(role: string, opts: { offer?: boolean } = {}) {
    if (!isAdminRole(role)) {
      await apiClient.logout();
      setError(t("admin.rejectNonAdmin"));
      return;
    }
    if (opts.offer !== false) {
      // Password sign-in: a different admin's Face ID on this phone no longer applies.
      const me = await apiClient.me().catch(() => null);
      await forgetBiometricIfOtherUser(me?.id ? String(me.id) : null);
      if (!(await isBiometricOn())) setBioOn(false);
      await offerBiometric();
    }
    await refresh();
    router.replace("/(app)");
  }

  async function onBiometric(label = bioLabel) {
    setError(null);
    setPending(true);
    try {
      const role = await signInWithBiometric(label);
      if (role) await enter(role, { offer: false });
    } catch (e: unknown) {
      if (e instanceof BiometricRefused) setBioOn(false);
      setError(e instanceof Error ? e.message : "Sign-in failed");
    } finally {
      setPending(false);
    }
  }

  async function onSubmitOtp() {
    if (!challenge) return;
    setError(null);
    setPending(true);
    try {
      const out = await apiClient.completeLoginOtp(challenge.token, otp.trim());
      await enter(out.user.role);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Login failed");
    } finally {
      setPending(false);
    }
  }

  async function onSubmit() {
    setError(null);
    const parsed = loginSchema.safeParse({ identifier, password });
    if (!parsed.success) {
      const key = parsed.error.issues[0]?.message;
      setError(key ? t(key) : t("auth.checkDetails"));
      return;
    }
    setPending(true);
    try {
      // Admin sign-in is never asked for a CAPTCHA; the portal also limits it to Admin and Super Admin accounts.
      const out = await apiClient.startLogin(identifier.trim(), password, { portal: "admin" });
      if (out.otp_required && out.challenge_token) {
        setPassword("");
        setChallenge({ token: out.challenge_token, emailHint: out.email_hint || "your email" });
        return;
      }
      await enter(String(out.user?.role));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Login failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <Screen>
      <ScreenHeader title={t("admin.signIn")} />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 20 }}>
          <Card>
            <View style={{ alignItems: "center", marginBottom: 16 }}>
              <BrandLockup height={128} />
            </View>
            <AppText color={colors.mutedForeground} style={{ marginBottom: 16 }}>
              {t("admin.signInHint")}
            </AppText>
            <View style={{ gap: 14 }}>
              <ErrorBanner message={error || rejectedReason} />
              {challenge ? (
                <>
                  <AppText color={colors.mutedForeground}>Enter the 6-digit OTP sent to {challenge.emailHint}.</AppText>
                  <Field label="One-Time Password" value={otp} onChangeText={setOtp} keyboardType="number-pad" maxLength={6} />
                  <PrimaryButton title="Verify OTP" loading={pending} onPress={onSubmitOtp} />
                  <PrimaryButton
                    title="Resend OTP"
                    variant="outline"
                    onPress={async () => {
                      setError(null);
                      try {
                        await apiClient.resendLoginOtp(challenge.token);
                      } catch (e: unknown) {
                        setError(e instanceof Error ? e.message : "Failed");
                      }
                    }}
                  />
                </>
              ) : (
              <>
              {bioOn ? (
                <>
                  <PrimaryButton title={`Sign in with ${bioLabel}`} loading={pending} onPress={() => void onBiometric()} />
                  <AppText variant="small" color={colors.mutedForeground} style={{ textAlign: "center" }}>
                    or sign in with your password
                  </AppText>
                </>
              ) : null}
              <Field label={t("auth.emailOrPhone")} value={identifier} onChangeText={setIdentifier} autoCapitalize="none" />
              <Field label={t("auth.password")} value={password} onChangeText={setPassword} secureTextEntry />
              <PrimaryButton title={pending ? t("admin.signingIn") : t("admin.signIn")} loading={pending} onPress={onSubmit} />
              </>
              )}
            </View>
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
