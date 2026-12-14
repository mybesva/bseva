-- Support tickets as chats: attachments and message types on messages, read markers on tickets.
-- Message types (text, attachment, card, quick_replies) are rendered by the apps from the server, so later
-- senders such as an AI assistant ("bot") need no app release.
ALTER TABLE support_ticket_messages ADD COLUMN IF NOT EXISTS message_kind TEXT;
ALTER TABLE support_ticket_messages ADD COLUMN IF NOT EXISTS attachment_path TEXT;
ALTER TABLE support_ticket_messages ADD COLUMN IF NOT EXISTS attachment_name TEXT;
ALTER TABLE support_ticket_messages ADD COLUMN IF NOT EXISTS attachment_type TEXT;
ALTER TABLE support_ticket_messages ADD COLUMN IF NOT EXISTS attachment_size INTEGER;
-- When the reporter (customer / pujari) and the support team last read the chat: unread counts and "Seen".
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS reporter_last_read_at TIMESTAMPTZ;
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS team_last_read_at TIMESTAMPTZ;
