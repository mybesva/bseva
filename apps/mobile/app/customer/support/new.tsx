import { useLocalSearchParams } from "expo-router";
import { ChatHeaderTitle } from "@/components/support/SupportChatKit";
import { NewSupportChat } from "@/components/support/NewSupportChat";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";

/** Start a support chat. `?booking=<id>` pre-selects that booking, `?category=` the topic. */
export default function NewSupportChatScreen() {
  const { t } = useI18n();
  const params = useLocalSearchParams<{ booking?: string; category?: string }>();
  const booking = Array.isArray(params.booking) ? params.booking[0] : params.booking;
  const category = Array.isArray(params.category) ? params.category[0] : params.category;
  return (
    <Screen>
      <ScreenHeader title={<ChatHeaderTitle title={t("chat.newChatTitle")} subtitle={t("chat.replyTime")} />} back />
      <NewSupportChat bookingId={booking || undefined} category={category || undefined} />
    </Screen>
  );
}
