import { useLocalSearchParams } from "expo-router";
import { SupportChatThread } from "@/components/support/SupportChatThread";

/** One support chat; notification links `/customer/support/{id}` and `/pujari/support/{id}` open here. */
export default function SupportChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const chatId = String(Array.isArray(id) ? id[0] : id || "");
  return <SupportChatThread key={chatId} chatId={chatId} />;
}
