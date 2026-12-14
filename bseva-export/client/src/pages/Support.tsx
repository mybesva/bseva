import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import Layout from "@/components/Layout";
import { CustomerPortal, PujariPortal } from "@/components/RolePortals";
import { PortalSegmentedTabs } from "@/components/PortalSegmentedTabs";
import { ContactPortalContent } from "@/components/ContactPortalContent";
import MyReports from "@/components/reports/MyReports";
import ReporterSupportChat from "@/components/support/ReporterSupportChat";
import { useLocation, useSearch } from "wouter";
import {
  supportContactTabFromSearch,
  supportPathWithTab,
  type SupportContactTabId,
} from "@/lib/portalProfileTab";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, apiBookings, type AuthUser } from "@/lib/api";
import { validateSupport } from "@/lib/fieldValidation";
import { useAuth } from "@/_core/hooks/useAuth";
import { useI18n } from "@/i18n/I18nProvider";
import { getLoginUrl } from "@/const";
import { Link } from "wouter";
import { toast } from "sonner";
import { formatDisplayDateTime } from "@/lib/formatDate";
import {
  CATEGORY_LABELS,
  EVENT_LABELS,
  STATUS_LABELS,
  asTicketList,
  priorityClass,
  statusClass,
  type SupportTicket,
} from "@/lib/supportTickets";
import { CUSTOMER_SUPPORT_CATS, PUJARI_SUPPORT_CATS } from "@bseva/config";

function categoryLabel(t: (k: string) => string, id: string) {
  const key = `web.support.category.${id}`;
  const translated = t(key);
  return translated === key ? CATEGORY_LABELS[id] || id : translated;
}

function PortalSupportContactPage({
  Portal,
  categories,
  supportPath,
}: {
  Portal: ComponentType<{ children: ReactNode }>;
  categories: readonly string[];
  supportPath: string;
}) {
  const { t } = useI18n();
  const search = useSearch();
  const [, setLocation] = useLocation();
  const activeTab = supportContactTabFromSearch(search);

  function setActiveTab(tab: SupportContactTabId) {
    setLocation(supportPathWithTab(supportPath, tab));
  }

  const tabs = [
    { id: "support", label: t("mobile.support") },
    { id: "contact", label: t("mobile.contact") },
    { id: "reports", label: "My Reports" },
  ];

  return (
    <Portal>
      <div className="max-w-6xl space-y-5">
        <h1 className="text-h1">{t("mobile.supportAndContact")}</h1>
        <PortalSegmentedTabs value={activeTab} onChange={(id) => setActiveTab(id as SupportContactTabId)} tabs={tabs} />
        {activeTab === "support" ? (
          <ReporterSupportChat basePath={supportPath} categories={categories} pujari={supportPath.startsWith("/pujari")} />
        ) : null}
        {activeTab === "contact" ? <ContactPortalContent /> : null}
        {activeTab === "reports" ? <MyReports /> : null}
      </div>
    </Portal>
  );
}

export function CustomerSupportPage() {
  return (
    <PortalSupportContactPage
      Portal={CustomerPortal}
      categories={CUSTOMER_SUPPORT_CATS}
      supportPath="/customer/support"
    />
  );
}

export function PujariSupportPage() {
  return (
    <PortalSupportContactPage
      Portal={PujariPortal}
      categories={PUJARI_SUPPORT_CATS}
      supportPath="/pujari/support"
    />
  );
}

function isPujariRole(role?: string | null) {
  return role === "pujari" || role === "head_pujari";
}

export default function SupportPage() {
  const { t } = useI18n();
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <Layout>
        <div className="container py-10">{t("common.loading")}</div>
      </Layout>
    );
  }
  if (user?.role === "customer") return <CustomerSupportPage />;
  if (isPujariRole(user?.role)) return <PujariSupportPage />;
  return (
    <Layout>
      <div className="container py-10 max-w-lg">
        <h1 className="text-h1 mb-2">{t("support.title")}</h1>
        <p className="text-muted-foreground mb-4">{t("web.support.signInPrompt")}</p>
        <Link href={getLoginUrl({ role: "pujari", returnPath: "/pujari/support" })}>
          <Button>{t("nav.login")}</Button>
        </Link>
      </div>
    </Layout>
  );
}
