/** Shapes from the support chat API (`/support/tickets*`), admin view. Every field is optional on purpose:
 * the server may add new kinds of events later and the app must draw them without crashing. */

export type ChatAuthorKind = "reporter" | "agent" | "bot" | "system" | string;

export type ChatAttachment = { name?: string; type?: string; size?: number | null; url?: string };

export type ChatCard = { title?: string; subtitle?: string | null; link?: string | null };

export type ChatEvent = {
  id: string;
  event_type?: string;
  body?: string | null;
  created_at?: string;
  author?: { kind?: ChatAuthorKind; name?: string } | null;
  message_kind?: string | null;
  attachment?: ChatAttachment | null;
  card?: ChatCard | null;
  quick_replies?: string[] | null;
  visibility?: string | null;
  actor_name?: string | null;
  actor_role?: string | null;
  author_id?: string | null;
};

export type ChatSettlement = {
  status?: string;
  settlement_amount_paise?: number | null;
  samagri_kit_paise?: number | null;
  payment_method?: string | null;
  payment_reference?: string | null;
  paid_offline_on?: string | null;
  settled_at?: string | null;
  due_date?: string | null;
};

export type ChatBooking = {
  id: string;
  booking_number?: string;
  service_name?: string;
  booking_date?: string;
  start_time?: string;
  location_label?: string;
  status?: string;
  settlement?: ChatSettlement | null;
};

export type ChatTicket = {
  id: string;
  ticket_number?: string;
  subject?: string;
  description?: string;
  status?: string;
  status_label?: string;
  category?: string;
  category_label?: string;
  priority?: string;
  priority_label?: string;
  unread_count?: number;
  last_message?: { body?: string | null; author_kind?: string; created_at?: string } | null;
  last_activity_at?: string;
  created_at?: string;
  booking_number?: string | null;
  service_name?: string | null;
  can_reply?: boolean;
  reopen_until?: string | null;
  reporter_name?: string | null;
  reporter_public_id?: string | null;
  reporter_phone?: string | null;
  reporter_email?: string | null;
  user_role?: string | null;
  reporter_type?: string | null;
  reporter_since?: string | null;
  user_id?: string | null;
  assigned_admin_id?: string | null;
  assigned_agent_name?: string | null;
  escalated_to?: string | null;
  escalated_to_label?: string | null;
  escalation_reason?: string | null;
  sla_due_at?: string | null;
  reporter_last_read_at?: string | null;
  team_last_read_at?: string | null;
  rating?: number | null;
  feedback?: string | null;
  resolution?: string | null;
  events?: ChatEvent[];
  booking?: ChatBooking | null;
};

export type TicketListResponse = {
  items?: ChatTicket[];
  total?: number;
  page?: number;
  pages?: number;
  counts?: Record<string, number>;
  inbox?: { mine?: number; unassigned?: number; escalated_to_me?: number; unread?: number } | null;
};

export type IdLabel = { id: string; label: string };

export type SupportMeta = {
  statuses?: IdLabel[];
  priorities?: IdLabel[];
  categories?: IdLabel[];
  escalation_teams?: IdLabel[];
  resolution_types?: IdLabel[];
  agents?: { id: string; name?: string; email?: string; role?: string }[];
  quick_replies?: { label: string; text: string }[];
  me?: { id: string; role?: string; is_super_admin?: boolean };
};
