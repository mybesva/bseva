import { ChatHeaderTitle } from "@/components/support/SupportChatKit";
import { SupportChatList } from "@/components/support/SupportChatList";
import { ScreenHeader } from "@/components/ScreenHeader";
import { Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";

/** Help & Support: the user's support chats (customer and pujari). */
export default function SupportChatsScreen() {
  const { t } = useI18n();
  return (
    <Screen>
      <ScreenHeader title={<ChatHeaderTitle title={t("chat.title")} subtitle={t("chat.replyTime")} />} back />
      <SupportChatList />
    </Screen>
  );
}
