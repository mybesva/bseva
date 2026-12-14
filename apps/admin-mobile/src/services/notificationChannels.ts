import { Platform } from "react-native";
import * as Notifications from "expo-notifications";

/**
 * B-Seva notification sounds. The backend picks one per notification and sends the matching
 * Android channel id (backend/app/services/notification_sounds.py); keep the two lists in step.
 * Android fixes a channel's sound when the channel is first created, so a new sound needs a new id.
 * Sound files live in assets/sounds and are bundled by the expo-notifications plugin (app.json).
 */
export const NOTIFICATION_CHANNELS = [
  {
    id: "bseva_general",
    name: "Booking updates",
    description: "Booking updates, payments and reminders from B-Seva",
    sound: "bseva_bell.wav",
  },
  {
    id: "bseva_new_booking",
    name: "New booking requests",
    description: "New puja requests for pujaris to accept or decline",
    sound: "bseva_new_booking.wav",
  },
  {
    id: "bseva_arrival",
    name: "Pujari arrived",
    description: "When your pujari reaches the puja location",
    sound: "bseva_arrived.wav",
  },
] as const;

/** Channels from older builds (no custom sound); removed so Settings shows only the ones in use. */
const OLD_CHANNEL_IDS = ["default", "ops"];

/** Sound key the backend puts in the push data ("sound"): bell, new_booking or arrived. */
export function playsSoundInForeground(data: Record<string, unknown> | undefined | null): boolean {
  const sound = typeof data?.sound === "string" ? data.sound : "";
  return sound === "new_booking" || sound === "arrived";
}

export async function ensureNotificationChannels(): Promise<void> {
  if (Platform.OS !== "android") return;
  for (const id of OLD_CHANNEL_IDS) {
    try {
      await Notifications.deleteNotificationChannelAsync(id);
    } catch {
      /* not there */
    }
  }
  for (const ch of NOTIFICATION_CHANNELS) {
    await Notifications.setNotificationChannelAsync(ch.id, {
      name: ch.name,
      description: ch.description,
      importance: Notifications.AndroidImportance.HIGH,
      sound: ch.sound,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: "#FF7A00",
      showBadge: true,
    });
  }
}
