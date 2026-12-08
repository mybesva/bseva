import AsyncStorage from "@react-native-async-storage/async-storage";
import type { AuthUser } from "@bseva/types";

const USER_CACHE_KEY = "bseva_user_cache_v1";

/** The last signed-in user, shown while the sign-in check can't reach the server (weak network, a deploy), so
 *  the person isn't sent to the login screen while their saved sign-in is still valid. */
export async function cachedUser(): Promise<AuthUser | null> {
  try {
    const raw = await AsyncStorage.getItem(USER_CACHE_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

export async function cacheUser(user: AuthUser | null): Promise<void> {
  try {
    if (user) await AsyncStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
    else await AsyncStorage.removeItem(USER_CACHE_KEY);
  } catch {
    /* storage unavailable: nothing cached */
  }
}
