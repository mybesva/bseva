import { useCallback, useEffect, useState } from "react";
import { Alert, Platform } from "react-native";
import { ApiError } from "@bseva/api-client";
import { MoreMenuRow } from "@/components/MoreMenuRow";
import { biometricSupport, isBiometricOn, turnOffBiometric, turnOnBiometric } from "@/services/biometric";

/** More menu row: turn Face ID / fingerprint sign-in on or off for this phone. Hidden on phones without it. */
export function BiometricRow() {
  const [label, setLabel] = useState("Face ID");
  const [available, setAvailable] = useState(false);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const support = await biometricSupport();
    setLabel(support.label);
    setAvailable(support.available);
    setOn(support.available && (await isBiometricOn()));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function enable(password?: string) {
    setBusy(true);
    try {
      await turnOnBiometric(label, password);
      setOn(true);
      Alert.alert(`${label} is on`, `Next time, sign in to B-Seva Admin with ${label}.`);
    } catch (e: unknown) {
      if (e instanceof ApiError && e.code === "REAUTH_REQUIRED" && !password) {
        // Signed in a while ago: confirm with the password first (iOS can ask in place; Android signs in again).
        if (Platform.OS === "ios") {
          Alert.prompt(
            "Enter your password",
            `To turn on ${label}, confirm your B-Seva Admin password.`,
            [
              { text: "Cancel", style: "cancel" },
              { text: "Continue", onPress: (value?: string) => value && void enable(value) },
            ],
            "secure-text",
          );
        } else {
          Alert.alert(`Sign in again to turn on ${label}`, "For your safety, sign out and sign in again, then turn it on.");
        }
      } else {
        Alert.alert(`${label} not turned on`, e instanceof Error ? e.message : "Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  function toggle() {
    if (busy) return;
    if (!on) {
      void enable();
      return;
    }
    Alert.alert(`Turn off ${label}?`, "You'll sign in with your password and code on this phone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Turn off",
        style: "destructive",
        onPress: async () => {
          setBusy(true);
          await turnOffBiometric();
          setOn(false);
          setBusy(false);
        },
      },
    ]);
  }

  if (!available) return null;
  return (
    <MoreMenuRow
      icon={label.includes("Face") ? "scan-outline" : "finger-print-outline"}
      label={`Sign in with ${label}`}
      value={on ? "On" : "Off"}
      disabled={busy}
      onPress={toggle}
    />
  );
}
