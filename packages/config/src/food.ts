/** Food: types and rules shared by the customer app, the website's Admin page and the Admin app. */
import { formatSlotTime } from "./bookingSlots";

export const FOOD_CATEGORIES = ["prasadam", "meal", "sweet", "snack", "other"] as const;
export type FoodCategory = (typeof FOOD_CATEGORIES)[number];
export const KITCHEN_TYPES = ["cloud_kitchen", "restaurant", "home_kitchen"] as const;
export type KitchenType = (typeof KITCHEN_TYPES)[number];
export const FOOD_PAPERS = ["fssai", "id_proof"] as const;
export type FoodPaper = (typeof FOOD_PAPERS)[number];

/** Same numbers as backend/app/food.py. */
export const FOOD_MAX_DAYS_AHEAD = 30;
export const FOOD_NOTICE_HOURS = [24, 48, 72] as const;

export type KitchenStatus = "draft" | "pending" | "approved" | "rejected" | "suspended";
export type DishStatus = "pending" | "approved" | "rejected";
export type FoodOrderStatus =
  | "awaiting_payment" | "placed" | "accepted" | "preparing" | "ready" | "out_for_delivery" | "completed" | "cancelled";
export type FoodStep = Extract<FoodOrderStatus, "accepted" | "preparing" | "ready" | "out_for_delivery" | "completed">;

export type KitchenCard = {
  id: string;
  name: string;
  about: string;
  kitchen_type: KitchenType;
  locality: string;
  city: string;
  photo_url: string | null;
  fssai_number: string;
  distance_km: number | null;
  delivers: boolean;
  pickup: boolean;
  can_deliver: boolean;
  delivery_radius_km: number;
  delivery_fee_paise: number;
  min_order_paise: number;
  notice_hours: number;
  opens_at: string;
  closes_at: string;
};
export type KitchenListItem = KitchenCard & { dish_names: string[]; from_paise: number };

export type FoodDishText = {
  name: string;
  description: string;
  ingredients: string;
  category: FoodCategory;
  portion: string;
  price_paise: number;
};
export type MenuDish = FoodDishText & { id: string; photo_url: string | null };
export type KitchenMenu = KitchenCard & { dishes: MenuDish[]; ordering_open: boolean };
export type MyDish = MenuDish & { is_available: boolean; status: DishStatus; status_note: string };

export type KitchenFields = {
  name: string;
  about: string;
  kitchen_type: KitchenType;
  phone: string;
  address: string;
  locality: string;
  city: string;
  state: string;
  pincode: string;
  latitude: number | null;
  longitude: number | null;
  fssai_number: string;
  delivers: boolean;
  pickup: boolean;
  delivery_radius_km: number;
  delivery_fee_paise: number;
  min_order_paise: number;
  notice_hours: number;
  opens_at: string;
  closes_at: string;
};
export type MyKitchen = KitchenFields & {
  id: string;
  status: KitchenStatus;
  status_note: string;
  is_open: boolean;
  photo_url: string | null;
  satvik_agreed_at: string | null;
  payout_holder: string;
  upi_id: string | null;
  bank_name: string | null;
  bank_ifsc: string | null;
  bank_account_last4: string | null;
  documents: { id: string; document_type: FoodPaper; uploaded_at: string }[];
  missing: string[];
  commission_percent: number | null;
};
export type KitchenPayout = {
  holder: string;
  upi_id?: string | null;
  bank_name?: string | null;
  bank_account_number?: string | null;
  bank_ifsc?: string | null;
};

export type FoodOrderItem = { name: string; portion: string; price_paise: number; quantity: number };
export type FoodOrderBase = {
  id: string;
  order_number: string;
  status: FoodOrderStatus;
  payment_status: "pending" | "paid" | "refunded" | "failed";
  fulfilment: "delivery" | "pickup";
  scheduled_for: string;
  kitchen_id: string;
  kitchen_name: string;
  note: string;
  items_paise: number;
  delivery_fee_paise: number;
  total_paise: number;
  cancelled_by: "customer" | "kitchen" | "admin" | "system" | null;
  cancel_reason: string;
  accept_by: string | null;
  created_at: string;
  completed_at: string | null;
  items: FoodOrderItem[];
};
export type FoodOrderEvent = { status: FoodOrderStatus; actor: string; created_at: string };
export type CustomerFoodOrder = FoodOrderBase & {
  address: string | null;
  events: FoodOrderEvent[];
  can_cancel: boolean;
  /** Only between the kitchen's yes and the handover. */
  handover_code?: string;
  kitchen_phone?: string;
  kitchen_address?: string;
  kitchen_latitude?: number | null;
  kitchen_longitude?: number | null;
  refund_status?: string | null;
};
export type KitchenFoodOrder = FoodOrderBase & {
  kitchen_paise: number;
  commission_paise: number;
  commission_percent: number;
  next_step: FoodStep | null;
  paid_out: boolean;
  /** Only while the order is open. */
  contact_name?: string | null;
  contact_phone?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  distance_km?: number | null;
};
export type KitchenEarnings = {
  due_paise: number;
  due_orders: number;
  paid_paise: number;
  coming_paise: number;
  completed_orders: number;
  payouts: { id: string; amount_paise: number; reference: string; paid_at: string }[];
};

export type FoodOrderRequest = {
  kitchen_id: string;
  items: { dish_id: string; quantity: number }[];
  fulfilment: "delivery" | "pickup";
  address_id?: string | null;
  date: string;
  time: string;
  note: string;
  expected_total_paise: number;
  idempotency_key: string;
};

export type FoodSummary = {
  kitchens_pending: number;
  dishes_pending: number;
  orders_open: number;
  commission_percent: number | null;
};
export type AdminKitchenRow = {
  id: string;
  name: string;
  city: string;
  locality: string;
  status: KitchenStatus;
  is_open: boolean;
  photo_url: string | null;
  submitted_at: string | null;
  owner_name: string;
  dishes: number;
  dishes_pending: number;
};
export type AdminKitchen = Omit<MyKitchen, "payout_holder"> & {
  owner: { name: string; email: string; phone: string | null };
  dishes: MyDish[];
  own_commission_percent: number | null;
  /** Super Admin only. */
  payout_holder?: string;
  bank_account_number?: string | null;
  earnings?: KitchenEarnings;
};
export type AdminFoodOrder = FoodOrderBase & {
  customer_name: string;
  contact_phone: string | null;
  address: string | null;
  handover_locked: boolean;
};
export type AdminFoodOrders = { items: AdminFoodOrder[]; total: number; page: number; pages: number };

export type FoodCart = Record<string, number>;

export function cartTotals(dishes: MenuDish[], cart: FoodCart, deliveryFeePaise: number) {
  const lines = dishes.filter((d) => cart[d.id] > 0).map((d) => ({ dish: d, quantity: cart[d.id] }));
  const items = lines.reduce((sum, l) => sum + l.dish.price_paise * l.quantity, 0);
  return { lines, count: lines.reduce((n, l) => n + l.quantity, 0), items, total: items + (items ? deliveryFeePaise : 0) };
}

/** The moment an order is for. Kitchens work in Indian time, whatever the phone's own zone is. */
export function foodOrderInstant(date: string, time: string): Date {
  return new Date(`${date}T${time.slice(0, 5)}:00+05:30`);
}

/** Why this day and time cannot be ordered, or null. The server checks the same again. */
export function foodTimeProblem(
  kitchen: Pick<KitchenCard, "notice_hours" | "opens_at" | "closes_at">, date: string, time: string, now = new Date(),
): "missing" | "closed" | "too_soon" | "too_far" | null {
  if (!date || !time) return "missing";
  const at = time.slice(0, 5);
  if (at < kitchen.opens_at || at > kitchen.closes_at) return "closed";
  const ahead = foodOrderInstant(date, time).getTime() - now.getTime();
  if (ahead < kitchen.notice_hours * 3_600_000) return "too_soon";
  return ahead > FOOD_MAX_DAYS_AHEAD * 86_400_000 ? "too_far" : null;
}

const IST_OFFSET_MS = 5.5 * 3_600_000;

/** "28-12-2026, 9:00 AM" in Indian time. */
export function formatFoodTime(iso: string): string {
  const d = new Date(new Date(iso).getTime() + IST_OFFSET_MS).toISOString();
  return `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}, ${formatSlotTime(d.slice(11, 16))}`;
}

/** "50", "50.5" or "" typed by a person -> paise; null when it is not an amount. */
export function rupeesToPaise(typed: string): number | null {
  const text = typed.trim().replace(/,/g, "");
  if (!text) return 0;
  return /^\d{1,6}(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : null;
}

/** Admin screens are in English only, like the rest of Admin. */
export const KITCHEN_STATUS_LABELS: Record<KitchenStatus, string> = {
  pending: "To check", approved: "Approved", rejected: "Sent back", suspended: "Stopped", draft: "Not sent yet",
};
export const KITCHEN_TYPE_LABELS: Record<KitchenType, string> = {
  cloud_kitchen: "Cloud kitchen", restaurant: "Restaurant", home_kitchen: "Home kitchen",
};
export const FOOD_PAPER_LABELS: Record<FoodPaper, string> = { fssai: "FSSAI licence", id_proof: "ID proof" };
export const FOOD_ORDER_LABELS: Record<FoodOrderStatus, string> = {
  awaiting_payment: "Payment pending", placed: "Waiting for the kitchen", accepted: "Accepted", preparing: "Being cooked",
  ready: "Ready", out_for_delivery: "On the way", completed: "Food given", cancelled: "Cancelled",
};
