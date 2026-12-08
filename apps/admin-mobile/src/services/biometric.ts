import { ApiError } from "@bseva/api-client";
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { apiClient } from "@/services/api";

/**
 * Face ID / fingerprint for the Admin app, on top of the backend's trusted devices (/auth/devices).
 * Turning it on registers this phone and keeps its device secret in the phone's secure storage (Keychain /
 * Keystore, this device only). Signing in asks for Face ID / fingerprint first, then uses the secret; the server
 * replaces the secret every time. Signing out keeps it on, so the next sign-in is one tap. Turning it off removes
 * the phone on the server and here.
 */
const DEVICE_KEY = "bseva_admin_trusted_device_v1";
const OFFERED_KEY = "bseva_admin_biometric_offered_v1";
const STORE_OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

type StoredDevice = { device_id: string; device_secret: string; user_id?: string };

export type BiometricSupport = { available: boolean; label: string };

/** Whether this phone has Face ID / fingerprint set up, and what to call it. */
export async function biometricSupport(): Promise<BiometricSupport> {
  try {
    const [hardware, enrolled, types] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
      LocalAuthentication.supportedAuthenticationTypesAsync(),
    ]);
    const face = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
    const label = face ? (Platform.OS === "ios" ? "Face ID" : "Face unlock") : Platform.OS === "ios" ? "Touch ID" : "Fingerprint";
    return { available: hardware && enrolled, label };
  } catch {
    return { available: false, label: "Fingerprint" };
  }
}

async function readDevice(): Promise<StoredDevice | null> {
  try {
    const raw = await SecureStore.getItemAsync(DEVICE_KEY, STORE_OPTS);
    return raw ? (JSON.parse(raw) as StoredDevice) : null;
  } catch {
    return null;
  }
}

async function saveDevice(device: StoredDevice | null) {
  if (device) await SecureStore.setItemAsync(DEVICE_KEY, JSON.stringify(device), STORE_OPTS);
  else await SecureStore.deleteItemAsync(DEVICE_KEY, STORE_OPTS).catch(() => undefined);
}

export async function isBiometricOn(): Promise<boolean> {
  return Boolean(await readDevice());
}

/** Whether we already offered to turn it on after a sign-in (so the question isn't asked every time). */
export async function wasBiometricOffered(): Promise<boolean> {
  return (await SecureStore.getItemAsync(OFFERED_KEY).catch(() => null)) === "1";
}

export async function markBiometricOffered() {
  await SecureStore.setItemAsync(OFFERED_KEY, "1").catch(() => undefined);
}

async function prompt(message: string): Promise<boolean> {
  const res = await LocalAuthentication.authenticateAsync({
    promptMessage: message,
    cancelLabel: "Cancel",
    disableDeviceFallback: false,
  });
  return res.success;
}

/** Turn it on for this phone. Asks for Face ID / fingerprint once to confirm. `password` is needed only when the
 *  sign-in is older than 15 minutes (the server answers REAUTH_REQUIRED). */
export async function turnOnBiometric(label: string, password?: string): Promise<void> {
  if (!(await prompt(`Turn on ${label} for B-Seva Admin`))) throw new Error(`${label} wasn't confirmed.`);
  const out = await apiClient.enrollTrustedDevice({
    device_name: `${Platform.OS === "ios" ? "iPhone" : "Android"} (B-Seva Admin)`,
    platform: Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "other",
    ...(password ? { password } : {}),
  });
  const me = await apiClient.me().catch(() => null);
  await saveDevice({ device_id: out.device_id, device_secret: out.device_secret, user_id: me?.id ? String(me.id) : undefined });
  await markBiometricOffered();
}

/** Turn it off: remove this phone on the server (best effort) and here. */
export async function turnOffBiometric(): Promise<void> {
  const device = await readDevice();
  if (device) await apiClient.removeTrustedDevice(device.device_id).catch(() => undefined);
  await saveDevice(null);
}

/** After a password sign-in: if this phone's Face ID belongs to a different admin, forget it here (the other
 *  admin can remove it from their account too). */
export async function forgetBiometricIfOtherUser(userId: string | null | undefined): Promise<void> {
  const device = await readDevice();
  if (device?.user_id && userId && device.user_id !== String(userId)) await saveDevice(null);
}

export class BiometricRefused extends Error {}

/** Sign in with Face ID / fingerprint. Resolves to the user's role, null when the person cancels, or throws
 *  BiometricRefused when the server no longer trusts this phone (it is then turned off here). */
export async function signInWithBiometric(label: string): Promise<string | null> {
  const device = await readDevice();
  if (!device) return null;
  if (!(await prompt(`Sign in to B-Seva Admin with ${label}`))) return null;
  try {
    const out = await apiClient.trustedDeviceLogin(device.device_id, device.device_secret);
    await saveDevice({ ...device, device_secret: out.device_secret });
    return String(out.user?.role || "");
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
      await saveDevice(null);
      throw new BiometricRefused(
        e.status === 403 ? e.message : `${label} sign-in is no longer available on this phone. Please sign in with your password.`,
      );
    }
    throw e;
  }
}
