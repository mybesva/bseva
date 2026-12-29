import { ReactNode, useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  LayoutDashboard,
  Users,
  UserCog,
  Church,
  Sparkles,
  Calendar,
  Video,
  Clock3,
  CreditCard,
  Star,
  Bell,
  Settings,
  LogOut,
  Menu,
  X,
  Flower2,
  BarChart3,
  FileText,
  LifeBuoy,
  IndianRupee,
  Lightbulb,
  Info,
  ShieldCheck,
  UserX,
  Flag,
  TrendingUp,
  Lock,
  Newspaper,
  UtensilsCrossed,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAuth } from "@/_core/hooks/useAuth";
import RolePortalGate from "@/components/RolePortalGate";
import { Skeleton } from "@/components/ui/skeleton";
import { displayTokenLabel } from "@bseva/config";
import { dictionaries } from "@bseva/locales";
import { api } from "@/lib/api";
import { adminBasePath, adminPath } from "@/const";
import ThemeToggle from "@/components/ThemeToggle";
import NotificationBell, { CountBadge } from "@/components/NotificationBell";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import BSevaLogo from "@/components/BSevaLogo";
import { AdminAccessProvider } from "@/components/AdminAccessContext";
import { clearAdminPermissionsCache, useAdminPermissions } from "@/hooks/useAdminPermissions";
import { ADMIN_ROUTE_ACCESS, accessForPath, accessKnown, canAccess } from "@/lib/adminAccess";
import { ShieldAlert } from "lucide-react";

interface AdminLayoutProps {
  children: ReactNode;
}

interface NavItem {
  nameKey: string;
  /** Plain label used when the locale has no `nameKey` entry yet. */
  label?: string;
  /** Path under the private admin base, e.g. "" or "/customers" */
  suffix?: string;
  /** Public site route outside the admin console (e.g. About Us). */
  externalHref?: string;
  icon: React.ComponentType<{ size?: number | string; className?: string }>;
}

type NavBadges = {
  bookings?: number;
  virtual_puja?: number;
  muhurtham?: number;
  pujaris?: number;
  payments?: number;
  settlements?: number;
  support?: number;
  tooltips?: Record<string, string>;
};

/** Sidebar items that show ACTION-REQUIRED counts (never unread/visit counts). */
const NAV_BADGE_KEYS: Record<string, keyof Omit<NavBadges, "tooltips">> = {
  "/pujaris": "pujaris",
  "/bookings": "bookings",
  "/virtual-puja": "virtual_puja",
  "/muhurtham": "muhurtham",
  "/settlements": "settlements",
  "/payments": "payments",
};

const navigation: NavItem[] = [
  { nameKey: "admin.dashboard", suffix: "", icon: LayoutDashboard },
  { nameKey: "admin.customers", suffix: "/customers", icon: Users },
  { nameKey: "admin.pujaris", suffix: "/pujaris", icon: UserCog },
  { nameKey: "admin.temples", suffix: "/temples", icon: Church },
  { nameKey: "admin.services", suffix: "/services", icon: Sparkles },
  { nameKey: "admin.recommendations", suffix: "/recommendations", icon: Lightbulb },
  { nameKey: "admin.samagri", suffix: "/samagri", icon: Flower2 },
  { nameKey: "admin.bookings", suffix: "/bookings", icon: Calendar },
  { nameKey: "admin.virtualPuja", suffix: "/virtual-puja", icon: Video },
  { nameKey: "admin.sevaEvents", suffix: "/seva-events", icon: Video },
  { nameKey: "admin.muhurtham", suffix: "/muhurtham", icon: Clock3 },
  { nameKey: "admin.settlements", suffix: "/settlements", icon: CreditCard },
  { nameKey: "admin.invoices", suffix: "/invoices", icon: FileText },
  { nameKey: "admin.security", suffix: "/security", icon: ShieldCheck },
  { nameKey: "admin.payments", suffix: "/payments", icon: CreditCard },
  { nameKey: "admin.pricing", suffix: "/pricing", icon: IndianRupee },
  { nameKey: "admin.permissions", suffix: "/permissions", icon: UserCog },
  { nameKey: "admin.reviews", suffix: "/reviews", icon: Star },
  { nameKey: "admin.reportsQueue", label: "User Reports", suffix: "/reports-queue", icon: Flag },
  { nameKey: "admin.accountDeletions", label: "Account Deletions", suffix: "/account-deletions", icon: UserX },
  { nameKey: "admin.food", suffix: "/food", icon: UtensilsCrossed },
  { nameKey: "admin.news", suffix: "/news", icon: Newspaper },
  { nameKey: "admin.sections", label: "News & Food Access", suffix: "/sections", icon: Lock },
  { nameKey: "admin.promos", suffix: "/promos", icon: Sparkles },
  { nameKey: "admin.reports", suffix: "/reports", icon: BarChart3 },
  { nameKey: "admin.insights", label: "Insights", suffix: "/insights", icon: TrendingUp },
  { nameKey: "admin.settings", suffix: "/settings", icon: Settings },
  { nameKey: "nav.about", externalHref: "/about", icon: Info },
];

const adminSidebarActionClass =
  "flex w-full min-w-0 items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-sidebar-foreground hover:bg-sidebar-accent/50";

function AdminShell({ children }: AdminLayoutProps) {
  const [location, setLocation] = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { user, logout, loading } = useAuth();
  const t = (key: string, label?: string) => dictionaries.en[key] || label || key;
  const { permissions, isSuper } = useAdminPermissions(user);
  const [badges, setBadges] = useState<NavBadges>({});
  const opsBase = adminBasePath();

  useEffect(() => {
    if (!user || (user.role !== "admin" && user.role !== "super_admin")) return;
    const loadBadges = () => {
      api<NavBadges>("/notifications/nav-badges")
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
  }, [user, location]);

  const perms = permissions ?? [];
  const permissionsReady = accessKnown(accessForPath(location, opsBase), isSuper, permissions);
  const can = (suffix: string) => canAccess(ADMIN_ROUTE_ACCESS[suffix], isSuper, perms);

  const filteredNavigation = useMemo(() => {
    return navigation.filter((item) => {
      if (item.externalHref) return true;
      if (!permissionsReady) return item.suffix === "";
      return canAccess(ADMIN_ROUTE_ACCESS[item.suffix ?? ""], isSuper, perms);
    });
  }, [isSuper, permissionsReady, perms]);

  const showLegal = permissionsReady && can("/legal");
  const showSupport = permissionsReady && can("/support");
  const showHeadRatings = permissionsReady && can("/head-ratings");
  // Public site pages (About, Contact, …) render inside this shell for admins; they need no permission.
  const pageAllowed = !location.startsWith(opsBase) || canAccess(accessForPath(location, opsBase), isSuper, perms);

  const handleLogout = async () => {
    clearAdminPermissionsCache();
    await logout();
    setLocation(opsBase);
  };

  const adminInitials = (user?.name || "A")
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const adminRoleLabel =
    user?.role === "super_admin" ? "Super Admin" : user?.role === "admin" ? "Admin" : displayTokenLabel(user?.role, "Admin");

  const navActive = (suffix: string) => {
    const href = adminPath(suffix);
    return location === href || (suffix !== "" && location.startsWith(`${href}/`));
  };

  if (loading) {
    return (
      <div className="min-h-screen p-8">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/50 z-40 lg:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      <aside
        className={cn(
          "fixed top-0 left-0 z-50 h-full w-64 overflow-hidden bg-sidebar border-r border-sidebar-border transition-transform duration-300 lg:translate-x-0 print:hidden",
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        <div className="flex flex-col h-full min-h-0">
          <div className="relative shrink-0 border-b border-sidebar-border p-4">
            <Button
              variant="ghost"
              size="icon"
              className="absolute right-1 top-1 lg:hidden text-sidebar-foreground"
              onClick={() => setSidebarOpen(false)}
            >
              <X size="1.25rem" />
            </Button>
            <Link href={adminPath("/profile")}>
              <a
                className="flex flex-col items-center gap-2 py-2 text-center"
                onClick={() => setSidebarOpen(false)}
              >
                <Avatar className="h-16 w-16 border-2 border-primary/30">
                  <AvatarFallback className="bg-primary text-lg font-bold text-primary-foreground">
                    {adminInitials}
                  </AvatarFallback>
                </Avatar>
                <div className="w-full min-w-0 px-1">
                  <p className="truncate text-sm font-bold leading-snug text-sidebar-foreground" title={user?.name || undefined}>
                    {user?.name || "Admin User"}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-sidebar-foreground">{adminRoleLabel}</p>
                </div>
              </a>
            </Link>
          </div>

          <nav className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-4 space-y-1">
              {filteredNavigation.map((item) => {
                const href = item.externalHref ?? adminPath(item.suffix ?? "");
                const active = item.externalHref
                  ? location === item.externalHref
                  : navActive(item.suffix ?? "");
                const badgeKey = item.suffix ? NAV_BADGE_KEYS[item.suffix] : undefined;
                return (
                  <Link key={item.externalHref ?? item.suffix ?? "dashboard"} href={href}>
                    <a
                      className={cn(
                        "flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors min-w-0",
                        active
                          ? "bg-primary/15 text-primary font-semibold"
                          : "text-sidebar-foreground hover:bg-sidebar-accent/50"
                      )}
                      onClick={() => setSidebarOpen(false)}
                    >
                      <item.icon size="1.125rem" className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{t(item.nameKey, item.label)}</span>
                      {badgeKey ? (
                        <CountBadge count={badges[badgeKey]} tooltip={badges.tooltips?.[badgeKey]} />
                      ) : null}
                    </a>
                  </Link>
                );
              })}
              {showSupport && (
                <Link href={adminPath("/support")}>
                  <a
                    className={cn(
                      adminSidebarActionClass,
                      navActive("/support") && "bg-primary/15 text-primary font-semibold"
                    )}
                    onClick={() => setSidebarOpen(false)}
                  >
                    <LifeBuoy size="1.125rem" className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">Support</span>
                    <CountBadge count={badges.support} tooltip={badges.tooltips?.support} />
                  </a>
                </Link>
              )}
              {showHeadRatings && (
                <Link href={adminPath("/head-ratings")}>
                  <a
                    className={cn(
                      adminSidebarActionClass,
                      navActive("/head-ratings") && "bg-primary/15 text-primary font-semibold"
                    )}
                    onClick={() => setSidebarOpen(false)}
                  >
                    <Star size="1.125rem" />
                    {t("nav.headRatings")}
                  </a>
                </Link>
              )}
              {showLegal && (
                <Link href={adminPath("/legal")}>
                  <a
                    className={cn(
                      adminSidebarActionClass,
                      navActive("/legal") && "bg-primary/15 text-primary font-semibold"
                    )}
                    onClick={() => setSidebarOpen(false)}
                  >
                    <FileText size="1.125rem" />
                    Terms & Conditions
                  </a>
                </Link>
              )}
          </nav>
        </div>
      </aside>

      <div className="min-w-0 lg:pl-64 print:pl-0">
        <header className="sticky top-0 z-40 h-16 bg-background/95 backdrop-blur border-b border-border flex items-center px-3 sm:px-4 lg:px-6 gap-2 sm:gap-3 print:hidden">
          <Button variant="ghost" size="icon" className="lg:hidden shrink-0" onClick={() => setSidebarOpen(true)}>
            <Menu size="1.25rem" />
          </Button>
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <Link href={adminPath("")}>
              <a className="flex min-w-0 items-center" onClick={() => setSidebarOpen(false)}>
                <BSevaLogo variant="full" size="portal" className="h-10 sm:h-11 max-w-[9.5rem]" />
              </a>
            </Link>
          </div>
          <NotificationBell inboxHref={adminPath("/notifications")} />
          <ThemeToggle className="shrink-0" />
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => void handleLogout()}
          >
            <LogOut size="1rem" className="mr-1.5" />
            Logout
          </Button>
        </header>
        <main className="min-w-0 p-4 lg:p-6 print:p-0" data-scroll-reset>
          <div className="admin-canvas">
            {!permissionsReady ? (
              <Skeleton className="h-40 w-full" />
            ) : pageAllowed ? (
              <AdminAccessProvider isSuper={isSuper} permissions={perms}>
                {children}
              </AdminAccessProvider>
            ) : (
              <AccessDenied />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

/** Shown instead of the page when an admin opens a module they have no permission for. */
function AccessDenied() {
  return (
    <div className="mx-auto mt-10 max-w-lg rounded-3xl border border-[#EFE2CF] bg-white p-8 text-center shadow-[0_22px_40px_-36px_rgba(120,60,10,0.55)] dark:border-white/10 dark:bg-[#152238]">
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FFF1E4] text-[#E86A00] dark:bg-[#FF7A00]/15">
        <ShieldAlert size="1.625rem" />
      </span>
      <h1 className="mt-4 text-xl font-bold text-[#0E1830] dark:text-white">You don&apos;t have access to this page</h1>
      <p className="mt-2 text-sm text-[#5B6478] dark:text-white/60">
        This module isn&apos;t included in your admin permissions. Ask a Super Admin if you need access.
      </p>
      <Link href={adminPath("")}>
        <a className="mt-6 inline-flex h-10 items-center rounded-xl bg-[#071A33] px-5 text-sm font-semibold text-white hover:bg-[#0D2445]">
          Back to dashboard
        </a>
      </Link>
    </div>
  );
}

export default function AdminLayout({ children }: AdminLayoutProps) {
  return (
    <RolePortalGate role="admin">
      <AdminShell>{children}</AdminShell>
    </RolePortalGate>
  );
}
