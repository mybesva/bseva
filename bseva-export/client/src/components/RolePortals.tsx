import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  LayoutDashboard,
  User,
  Wallet,
  Calendar,
  CalendarDays,
  FileText,
  LogOut,
  Menu,
  FolderOpen,
  Clock,
  Landmark,
  Sparkles,
  ClipboardList,
  ListChecks,
  Star,
  Gift,
  Flower2,
  Info,
  Users,
  Newspaper,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useAuth } from "@/_core/hooks/useAuth";
import { api, apiBase, getToken, pujariMediaUrl } from "@/lib/api";
import { releaseStaleUiLocks } from "@/lib/releaseStaleUiLocks";
import RolePortalGate from "@/components/RolePortalGate";
import PujariProfileGate from "@/components/PujariProfileGate";
import ThemeToggle from "@/components/ThemeToggle";
import FooterRights from "@/components/FooterRights";
import SeasonalPopup from "@/components/SeasonalPopup";
import RatingPrompt from "@/components/RatingPrompt";
import BSevaLogo from "@/components/BSevaLogo";
import NotificationBell, { CountBadge } from "@/components/NotificationBell";
import { usePublicConfig } from "@/hooks/usePublicConfig";
import { useI18n } from "@/i18n/I18nProvider";
import { LanguageSelector } from "@/components/LanguageSelector";

type NavItem = { labelKey: string; href: string; icon: React.ComponentType<{ size?: number | string }> };

/** Persist sidebar scroll across SPA navigations (nav remounts on route change). */
const sidebarScrollY: Record<string, number> = {};

const customerNav: NavItem[] = [
  { labelKey: "nav.dashboard", href: "/customer", icon: LayoutDashboard },
  { labelKey: "nav.ourServices", href: "/services", icon: Flower2 },
  { labelKey: "nav.bookings", href: "/customer/bookings", icon: Calendar },
  { labelKey: "seva.familySankalp", href: "/customer/family-sankalp", icon: Users },
  { labelKey: "news.tab", href: "/news", icon: Newspaper },
  { labelKey: "customer.myProfile", href: "/customer/profile", icon: User },
  { labelKey: "customer.walletPayments", href: "/customer/wallet", icon: Wallet },
  { labelKey: "nav.invoices", href: "/customer/invoices", icon: FileText },
  { labelKey: "nav.rewards", href: "/customer/rewards", icon: Sparkles },
  { labelKey: "mobile.supportAndContact", href: "/customer/support", icon: FileText },
  { labelKey: "nav.about", href: "/about", icon: Info },
];

const pujariNav: NavItem[] = [
  { labelKey: "nav.dashboard", href: "/pujari", icon: LayoutDashboard },
  { labelKey: "nav.bookings", href: "/pujari/bookings", icon: Calendar },
  { labelKey: "nav.allPujas", href: "/pujari/head/bookings", icon: ClipboardList },
  { labelKey: "nav.availability", href: "/pujari/availability", icon: Clock },
  { labelKey: "pujari.serviceOffers", href: "/pujari/services", icon: ListChecks },
  { labelKey: "nav.earnings", href: "/pujari/earnings", icon: Wallet },
  { labelKey: "seva.pujari.eventsTitle", href: "/pujari/seva-events", icon: CalendarDays },
  { labelKey: "nav.onboarding", href: "/pujari/onboarding", icon: Sparkles },
  { labelKey: "news.tab", href: "/news", icon: Newspaper },
  { labelKey: "nav.profile", href: "/pujari/profile", icon: User },
  { labelKey: "nav.documents", href: "/pujari/documents", icon: FolderOpen },
  { labelKey: "nav.bank", href: "/pujari/bank", icon: Landmark },
  { labelKey: "nav.referral", href: "/pujari/referral", icon: Gift },
  { labelKey: "nav.headRatings", href: "/pujari/head-ratings", icon: Star },
  { labelKey: "nav.pujariDirectory", href: "/pujari/head/pujaris", icon: Users },
  { labelKey: "mobile.supportAndContact", href: "/pujari/support", icon: FileText },
  { labelKey: "nav.about", href: "/about", icon: Info },
];

const HEAD_ONLY_LINKS = new Set(["/pujari/head/bookings", "/pujari/head-ratings", "/pujari/head/pujaris"]);

function PortalShell({
  role,
  headPujari,
  nav,
  children,
  photoUrl,
  photoRequired,
  headerBelow,
}: {
  role: "customer" | "pujari";
  headPujari?: boolean;
  nav: NavItem[];
  children: ReactNode;
  photoUrl?: string | null;
  photoRequired?: boolean;
  headerBelow?: ReactNode;
}) {
  const [location, setLocation] = useLocation();
  const [open, setOpen] = useState(false);
  const navRef = useRef<HTMLElement | null>(null);
  const scrollKey = `${role}-sidebar`;
  const { user, logout } = useAuth();
  const { config } = usePublicConfig();
  const { t } = useI18n();
  const [badges, setBadges] = useState<{
    bookings?: number;
    notifications?: number;
    support?: number;
    tooltips?: Record<string, string>;
  }>({});

  async function handleLogout() {
    await logout();
    releaseStaleUiLocks();
    setLocation("/");
  }

  useEffect(() => {
    setOpen(false);
    releaseStaleUiLocks();
  }, [location]);

  useEffect(() => {
    const loadBadges = () => {
      api<{
        bookings?: number;
        notifications?: number;
        support?: number;
        tooltips?: Record<string, string>;
      }>("/notifications/nav-badges")
        .then(setBadges)
        .catch(() => setBadges({}));
    };
    loadBadges();
    const id = window.setInterval(loadBadges, 30000);
    window.addEventListener("bseva-notifications-changed", loadBadges);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("bseva-notifications-changed", loadBadges);
    };
  }, [location, user?.id]);

  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;
    el.scrollTop = sidebarScrollY[scrollKey] || 0;
  }, [location, scrollKey, nav]);

  const initials = (user?.name || "?")
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  // Both portals use the navy sidebar with a profile card; `isCustomer` kept for role-specific bits.
  const roleLabel = headPujari ? t("auth.headPujari") : role === "pujari" ? t("auth.pujari") : t("auth.customer");
  const isCustomer = true;
  /** Nav groups: work · account · help. */
  const groupBreakBefore = new Set(
    role === "customer" ? ["/customer/profile", "/customer/support"] : ["/pujari/profile", "/pujari/support"],
  );

  const Sidebar = (
    <div className={cn("flex h-full min-h-0 flex-col text-sidebar-foreground", isCustomer ? "bg-[#071A33]" : "bg-sidebar")}>
      {isCustomer ? (
        <div className="shrink-0 p-4">
          <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.06] p-3.5">
            <Avatar className="h-12 w-12 shrink-0 ring-2 ring-[#D4AF37] ring-offset-2 ring-offset-[#071A33]">
              {photoUrl ? <AvatarImage src={photoUrl} alt="" /> : null}
              <AvatarFallback className="bg-gradient-to-br from-[#FFB347] to-[#FF7A00] text-base font-extrabold text-[#071A33]">{initials}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold" title={user?.name || undefined}>{user?.name}</p>
              {role === "pujari" ? <PujariRating rating={user?.rating} /> : null}
              {user?.public_id ? <p className="truncate font-mono text-[0.6875rem] text-white/60">{user.public_id}</p> : null}
              <p className="mt-1 text-[0.6562rem] font-extrabold uppercase tracking-[0.14em] text-[#FF7A00]">
                {roleLabel}
              </p>
            </div>
          </div>
          {headerBelow ? <div className="mt-2 text-center">{headerBelow}</div> : null}
        </div>
      ) : null}
      <div className={cn("p-4 border-b border-sidebar-border shrink-0", isCustomer && "hidden")}>
        <div className="flex flex-col items-center text-center gap-2 py-2">
          <Avatar className={cn("border-2 border-primary/30", photoRequired ?"h-24 w-24" :"h-16 w-16")}>
            {photoUrl ? <AvatarImage src={photoUrl} alt="" /> : null}
            <AvatarFallback className="bg-sidebar-accent text-lg">{initials}</AvatarFallback>
          </Avatar>
          <div className="w-full text-center px-1">
            <p className="font-bold text-sm leading-snug truncate" title={user?.name || undefined}>
              {user?.name}
            </p>
            {role === "pujari" ? <PujariRating rating={user?.rating} /> : null}
            {user?.public_id ? (
              <p className="text-xs text-sidebar-foreground/85 font-mono mt-0.5 truncate">{user.public_id}</p>
            ) : null}
            <p className="text-xs text-sidebar-foreground">
              {roleLabel}
            </p>
            {headerBelow}
          </div>
        </div>
      </div>
      <nav
        ref={navRef}
        className={cn("flex-1 min-h-0 overflow-y-auto overscroll-contain py-3 space-y-1", isCustomer ? "px-3 pt-1" : "px-2")}
        onScroll={(e) => {
          sidebarScrollY[scrollKey] = (e.target as HTMLElement).scrollTop;
        }}
      >
          {nav.filter((item) => item.href !== "/news" || config.news_live).map((item) => {
            const routeActive =
              location === item.href ||
              (item.href !== "/customer" && item.href !== "/pujari" && location.startsWith(item.href));
            return (
              <div key={item.href}>
              {groupBreakBefore.has(item.href) ? <div className="mx-1 my-2.5 h-px bg-white/10" aria-hidden /> : null}
              <Link
                href={item.href}
                className={cn(
                  "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
                  isCustomer
                    ? routeActive
                      ? "rounded-xl bg-[#FF7A00] py-2.5 font-bold text-[#071A33] shadow-[0_10px_20px_-12px_rgba(255,122,0,0.9)]"
                      : "rounded-xl py-2.5 font-semibold text-white/80 hover:bg-white/[0.07] hover:text-white"
                    : routeActive
                      ? "bg-sidebar-accent text-primary font-medium"
                      : "hover:bg-sidebar-accent/60",
                )}
                onClick={() => {
                  if (navRef.current) sidebarScrollY[scrollKey] = navRef.current.scrollTop;
                  setOpen(false);
                }}
              >
                <item.icon size="1.125rem" />
                {t(item.labelKey)}
                <CountBadge
                  count={
                    item.href.endsWith("/notifications")
                      ? badges.notifications
                      : item.href.endsWith("/support")
                        ? badges.support
                        : 0
                  }
                  tooltip={
                    item.href.endsWith("/notifications")
                      ? t("notifications.unreadCount", { count: badges.notifications || 0 })
                      : item.href.endsWith("/support")
                        ? t("notifications.unreadSupport", { count: badges.support || 0 })
                        : undefined
                  }
                />
              </Link>
              </div>
            );
          })}
      </nav>
    </div>
  );

  return (
    <div className="min-h-screen bg-background flex print:block print:min-h-0">
      <aside className="hidden lg:block w-64 shrink-0 border-r border-border h-screen sticky top-0 print:hidden">{Sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute left-0 top-0 bottom-0 w-72 max-w-[85vw] shadow-xl">{Sidebar}</aside>
        </div>
      )}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-40 flex h-16 items-center gap-2 sm:gap-3 border-b bg-background px-3 sm:px-4 lg:px-6 print:hidden">
          <Button variant="ghost" size="icon" className="lg:hidden shrink-0" onClick={() => setOpen(true)} aria-label={t("nav.openMenu")}>
            <Menu size="1.375rem" />
          </Button>
          <Link href={role === "pujari" ? "/pujari" : "/customer"} className="flex shrink-0 items-center">
            <BSevaLogo variant="full" size="portal" />
          </Link>
          {role === "pujari" && user?.name ? (
            <p className="hidden sm:block min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {t("web.pujari.headerWelcome", { name: user.name })}
            </p>
          ) : null}
          <div className="ml-auto flex items-center gap-1 sm:gap-2 min-w-0">
            {role === "customer" ? (
              <Link href="/services?focus=pujas" className="book-puja-cta-wrap">
                <span className="book-puja-cta inline-flex h-9 shrink-0 items-center justify-center rounded-md bg-primary px-3 sm:px-4 text-sm font-bold text-primary-foreground">
                  {t("nav.bookPuja")}
                </span>
              </Link>
            ) : null}
            <LanguageSelector />
            <NotificationBell inboxHref={role === "pujari" ? "/pujari/notifications" : "/customer/notifications"} />
            <ThemeToggle className="shrink-0" />
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => void handleLogout()}
            >
              <LogOut size="1rem" className="mr-1.5 hidden sm:inline" />
              {t("nav.logout")}
            </Button>
          </div>
        </header>
        <main className="flex-1 min-w-0 p-4 lg:p-8 print:p-0" data-scroll-reset>
          <div className="app-canvas">{children}</div>
        </main>
        <footer className="border-t py-4 text-center text-xs text-muted-foreground print:hidden"><FooterRights /></footer>
      </div>
    </div>
  );
}

function CustomerShell({ children }: { children: ReactNode }) {
  const { user, refresh } = useAuth();
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoVersion, setPhotoVersion] = useState(0);
  // The signed-in profile says whether there is a photo. Most customers have none, and asking for a missing
  // photo answers 404, which the browser logs as an error on every page.
  const photoPath =
    user?.role === "customer"
      ? String((user.profile as { profile_photo_path?: string | null } | null | undefined)?.profile_photo_path || "")
      : "";

  // Photo added, replaced or removed on the Profile page: reload the profile, then the image.
  useEffect(() => {
    const onPhotoChanged = () => void refresh().then(() => setPhotoVersion((v) => v + 1));
    window.addEventListener("bseva:customer-photo", onPhotoChanged);
    return () => window.removeEventListener("bseva:customer-photo", onPhotoChanged);
  }, [refresh]);

  useEffect(() => {
    const token = getToken();
    if (!token || !photoPath) {
      setPhotoUrl(null);
      return;
    }
    let objectUrl: string | null = null;
    let cancelled = false;
    fetch(`${apiBase()}/api/v1/customer/profile/photo`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (cancelled) return;
        objectUrl = blob ? URL.createObjectURL(blob) : null;
        setPhotoUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setPhotoUrl(null);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [user?.id, photoPath, photoVersion]);

  // Wallet link only while the customer wallet is on, or while the customer still has money in it.
  const [showWallet, setShowWallet] = useState(false);
  useEffect(() => {
    if (!user?.id || user.role !== "customer") return;
    api<{ wallet?: { balance_paise?: number }; customer_wallet_enabled?: boolean }>("/wallet")
      .then((r) => setShowWallet(r.customer_wallet_enabled !== false || Number(r.wallet?.balance_paise || 0) > 0))
      .catch(() => setShowWallet(false));
  }, [user?.id, user?.role]);
  const nav = showWallet ? customerNav : customerNav.filter((item) => item.href !== "/customer/wallet");

  return (
    <PortalShell role="customer" nav={nav} photoUrl={photoUrl}>
      {children}
    </PortalShell>
  );
}

function PujariShell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { user } = useAuth();
  const { t } = useI18n();
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [nav, setNav] = useState(pujariNav);
  const [profile, setProfile] = useState<any>(null);

  useEffect(() => {
    void pujariMediaUrl("photo").then(setPhotoUrl);
  }, []);

  useEffect(() => {
    api<any>("/pujari/profile")
      .then((p) => {
        setProfile(p);
        const pct = Number(p.profile_completion_percentage || 0);
        const fullyVerified =
          p.profile_status === "verified" ||
          (p.verification_status === "approved" && (!!p.profile_submitted_at || pct >= 100));
        const profileDone = !!p.profile_submitted_at || fullyVerified;
        const isHead = !!p.is_head_pujari || user?.role === "head_pujari";
        let next = profileDone
          ? pujariNav.filter((item) => item.href !== "/pujari/onboarding")
          : [...pujariNav];
        if (!isHead) {
          next = next.filter((item) => !HEAD_ONLY_LINKS.has(item.href));
        }
        setNav(next);
      })
      .catch(() => setNav(pujariNav.filter((item) => !HEAD_ONLY_LINKS.has(item.href))));
  }, [location, user?.role]);

  const headerBelow = profile ? (() => {
    const status = String(profile.profile_status || "");
    const pct = Number(profile.profile_completion_percentage || 0);
    const verified =
      status === "verified" ||
      (profile.verification_status === "approved" && (!!profile.profile_submitted_at || pct >= 100));
    const underReview =
      !verified &&
      (status === "under_review" ||
        status === "submitted" ||
        profile.verification_status === "under_review" ||
        !!profile.profile_submitted_at);
    const badgeLabel = verified
      ? t("pujari.verified")
      : underReview
        ? t("pujari.underReview")
        : status === "ready_for_submission"
          ? t("pujari.readyToSubmit")
          : t("pujari.notVerified");

    return (
      <div className="mt-2 w-full space-y-2 border-t border-sidebar-border/50 pt-2">
        <div
          className={`mx-auto inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold ${
            verified
              ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
              : underReview
                ? "bg-amber-500/20 text-amber-200 border border-amber-500/40"
                : "bg-orange-500/20 text-orange-300 border border-orange-500/40"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              verified ? "bg-emerald-400" : underReview ? "bg-amber-300" : "bg-orange-400"
            }`}
          />
          {badgeLabel}
        </div>
      </div>
    );
  })() : null;

  return (
    <PortalShell
      role="pujari"
      nav={nav}
      photoUrl={photoUrl}
      photoRequired
      headerBelow={headerBelow}
      headPujari={!!profile?.is_head_pujari || user?.role === "head_pujari"}
    >
      {children}
    </PortalShell>
  );
}


function PujariRating({ rating }: { rating?: { average: number | null; count: number } }) {
  const count = rating?.count ?? 0;
  const score = (rating?.average ?? 0).toFixed(1);
  const people = count === 1 ? "1 customer" : `${count} customers`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="mt-0.5 inline-flex cursor-default items-center gap-1 text-xs font-semibold tabular-nums">
          <Star className="size-3.5 fill-[#D4AF37] text-[#D4AF37]" aria-hidden />
          {score}/5 ({count})
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">
        {score} rating out of 5, given by {people}
      </TooltipContent>
    </Tooltip>
  );
}

export function CustomerPortal({ children }: { children: ReactNode }) {
  return (
    <RolePortalGate role="customer">
      <CustomerShell>
        <SeasonalPopup />
        <RatingPrompt />
        {children}
      </CustomerShell>
    </RolePortalGate>
  );
}

export function PujariPortal({ children }: { children: ReactNode }) {
  return (
    <RolePortalGate role="priest">
      <PujariProfileGate>
        <PujariShell>
          <SeasonalPopup />
          <RatingPrompt />
          {children}
        </PujariShell>
      </PujariProfileGate>
    </RolePortalGate>
  );
}
