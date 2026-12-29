import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { useEffect } from "react";
import { Route, Switch, useLocation } from "wouter";

function RedirectTo({ to }: { to: string }) {
  const [, setLocation] = useLocation();
  useEffect(() => {
    setLocation(to, { replace: true });
  }, [setLocation, to]);
  return null;
}
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import Home from "./pages/Home";
import AdminDashboard from "./pages/admin/Dashboard";
import AdminCustomers from "./pages/admin/Customers";
import AdminPujaris, { HeadPujarisPage } from "./pages/admin/Pujaris";
import AdminTemples from "./pages/admin/Temples";
import AdminServices from "./pages/admin/ServicesAdmin";
import AdminRecommendations from "./pages/admin/Recommendations";
import AdminBulkImport from "./pages/admin/BulkImport";
import AdminBookings from "./pages/admin/Bookings";
import AdminVirtualPuja from "./pages/admin/VirtualPuja";
import AdminSevaEvents from "./pages/admin/SevaEventsAdmin";
import AdminMuhurtham from "./pages/admin/Muhurtham";
import AdminPayments from "./pages/admin/Payments";
import AdminReviews from "./pages/admin/Reviews";
import AdminSamagri from "./pages/admin/Samagri";
import AdminNotifications from "./pages/admin/Notifications";
import AdminFood from "./pages/admin/FoodAdmin";
import AdminNews from "./pages/admin/NewsAdmin";
import AdminSections from "./pages/admin/SectionsAdmin";
import AdminPromos from "./pages/admin/PromosAdmin";
import AdminSettings from "./pages/admin/Settings";
import AdminProfile from "./pages/admin/AdminProfile";
import AdminLegal from "./pages/admin/Legal";
import AdminSupport from "./pages/admin/Support";
import AdminEmailTemplates from "./pages/admin/EmailTemplates";
import AdminSMSTemplates from "./pages/admin/SMSTemplates";
import AdminReports from "./pages/admin/Reports";
import AdminInsights from "./pages/admin/Insights";
import Book from "./pages/Book";
import BookingConfirmation from "./pages/BookingConfirmation";
import PaymentReturn from "./pages/PaymentReturn";
import PaymentCheckout from "./pages/PaymentCheckout";
import BookingReceipt from "./pages/BookingReceipt";
import JoinMeetPage from "./pages/JoinMeetPage";
import MyBookings from "./pages/MyBookings";
import PujariDashboard from "./pages/pujari/Dashboard";
import PujariProfilePage from "./pages/pujari/Profile";
import PujariDocumentsPage from "./pages/pujari/Documents";
import PujariOnboarding from "./pages/pujari/Onboarding";
import PujariAddressPage from "./pages/pujari/AddressPage";
import PujariBankPage from "./pages/pujari/BankPage";
import PujariReferralPage from "./pages/pujari/ReferralPage";
import PujariAvailabilityPage from "./pages/pujari/AvailabilityPage";
import PujariServicesPage from "./pages/pujari/ServicesPage";
import PujariBookingsPage from "./pages/pujari/BookingsPage";
import PujariSevaEventsPage from "./pages/pujari/SevaEventsPage";
import PujariBookingDetailPage from "./pages/pujari/BookingDetailPage";
import PujariChangePasswordPage from "./pages/pujari/ChangePasswordPage";
import PujariEarningsPage from "./pages/pujari/EarningsPage";
import { CustomerTermsPage, PujariTermsPage } from "./pages/portal/TermsPage";
import Services from "./pages/Services";
import ServiceDetail from "./pages/ServiceDetail";
import Astrology from "./pages/Astrology";
import News from "./pages/News";
import About from "./pages/About";
import Contact from "./pages/Contact";
import Login from "./pages/Login";
import Register from "./pages/Register";
import LegalDocPage from "./components/legal/LegalDocPage";
import ForgotPasswordPage from "./pages/ForgotPassword";
import DeleteAccountPage from "./pages/DeleteAccount";
import AccountDeletionPendingListener from "./components/account/AccountDeletionPendingListener";
import AdminAccountDeletions from "./pages/admin/AccountDeletions";
import AdminReportsQueue from "./pages/admin/ReportsQueue";
import CustomerDashboard from "./pages/customer/Dashboard";
import CustomerProfilePage from "./pages/customer/Profile";
import CustomerAddressPage from "./pages/customer/Address";
import CustomerWalletPage from "./pages/customer/WalletPage";
import CustomerBookingsPage from "./pages/customer/BookingsPage";
import CustomerHistoryPage from "./pages/customer/HistoryPage";
import CustomerChangePasswordPage from "./pages/customer/ChangePasswordPage";
import { AuthProvider } from "./lib/AuthContext";
import { LanguageSync } from "./i18n/LanguageSync";
import FcmBootstrap from "./components/FcmBootstrap";
import { ServiceAvailabilityProvider } from "./lib/ServiceAvailabilityContext";
import LogoWatermark from "./components/LogoWatermark";
import AdminSettlements from "./pages/admin/Settlements";
import AdminInvoices from "./pages/admin/Invoices";
import AdminSecurity from "./pages/admin/Security";
import AdminPricingRules from "./pages/admin/PricingRules";
import AdminPermissionsPage from "./pages/admin/AdminPermissions";
import SupportPage, { CustomerSupportPage, PujariSupportPage } from "./pages/Support";
import HeadRatingsPage from "./pages/HeadRatings";
import HeadBookingsPage from "./pages/pujari/HeadBookingsPage";
import CustomerInvoicesPage from "./pages/customer/InvoicesPage";
import CustomerRewardsPage from "./pages/customer/RewardsPage";
import SevaHub from "./pages/seva/SevaHub";
import SevaEventDetail from "./pages/seva/SevaEventDetail";
import FamilySankalpPage from "./pages/customer/FamilySankalp";
import PublicPujariProfile from "./pages/PublicPujariProfile";
import AdminPujariDetail, { HeadPujariDetailPage } from "./pages/admin/PujariDetail";
import { adminBasePath } from "./const";
import { adminRoute } from "./components/AdminRouteGate";
import { CustomerNotificationsPage, PujariNotificationsPage } from "./pages/NotificationsInbox";
import ScrollToTop from "./components/ScrollToTop";

function Router() {
  const ops = adminBasePath();

  return (
    <>
      <ScrollToTop />
      <Switch>
      <Route path="/" component={Home} />
      <Route path="/login" component={Login} />
      <Route path="/register" component={Register} />
      <Route path="/forgot-password" component={ForgotPasswordPage} />
      <Route path="/delete-account" component={DeleteAccountPage} />
      <Route path="/privacy-policy">{() => <LegalDocPage slug="privacy-policy" />}</Route>
      <Route path="/customer-terms">{() => <LegalDocPage slug="customer-terms" />}</Route>
      <Route path="/pujari-terms">{() => <LegalDocPage slug="pujari-terms" />}</Route>
      <Route path="/app-terms">{() => <LegalDocPage slug="app-terms" />}</Route>
      <Route path="/refund-policy">{() => <LegalDocPage slug="refund-policy" />}</Route>
      <Route path="/privacy">{() => <RedirectTo to="/privacy-policy" />}</Route>
      <Route path="/terms">{() => <RedirectTo to="/customer-terms" />}</Route>
      <Route path="/terms-and-conditions">{() => <RedirectTo to="/customer-terms" />}</Route>
      <Route path="/cancellation-policy">{() => <RedirectTo to="/refund-policy" />}</Route>
      <Route path="/customer" component={CustomerDashboard} />
      <Route path="/customer/profile" component={CustomerProfilePage} />
      <Route path="/customer/address" component={CustomerAddressPage} />
      <Route path="/customer/wallet" component={CustomerWalletPage} />
      <Route path="/customer/bookings" component={CustomerBookingsPage} />
      <Route path="/customer/notifications" component={CustomerNotificationsPage} />
      <Route path="/customer/history" component={CustomerHistoryPage} />
      <Route path="/customer/change-password" component={CustomerChangePasswordPage} />
      <Route path="/customer/support" component={CustomerSupportPage} />
      <Route path="/customer/support/:id" component={CustomerSupportPage} />
      <Route path="/customer/invoices" component={CustomerInvoicesPage} />
      <Route path="/customer/rewards" component={CustomerRewardsPage} />
      <Route path="/customer/my-seva">{() => <RedirectTo to="/customer/bookings" />}</Route>
      <Route path="/customer/family-sankalp" component={FamilySankalpPage} />
      <Route path="/customer/terms" component={CustomerTermsPage} />
      <Route path="/pujari-profile/:id" component={PublicPujariProfile} />
      <Route path="/pujari/bookings/:id" component={PujariBookingDetailPage} />
      <Route path="/pujari/bookings" component={PujariBookingsPage} />
      <Route path="/pujari/seva-events" component={PujariSevaEventsPage} />
      <Route path="/pujari/notifications" component={PujariNotificationsPage} />
      <Route path="/pujari" component={PujariDashboard} />
      <Route path="/pujari/head-ratings" component={HeadRatingsPage} />
      <Route path="/pujari/head/bookings" component={HeadBookingsPage} />
      <Route path="/pujari/head/pujaris/:id">{() => <HeadPujariDetailPage />}</Route>
      <Route path="/pujari/head/pujaris">{() => <HeadPujarisPage />}</Route>
      <Route path="/pujari/onboarding" component={PujariOnboarding} />
      <Route path="/pujari/profile" component={PujariProfilePage} />
      <Route path="/pujari/angikara">{() => <RedirectTo to="/pujari/profile" />}</Route>
      <Route path="/pujari/experience">{() => <RedirectTo to="/pujari/profile" />}</Route>
      <Route path="/pujari/address" component={PujariAddressPage} />
      <Route path="/pujari/documents" component={PujariDocumentsPage} />
      <Route path="/pujari/services" component={PujariServicesPage} />
      <Route path="/pujari/availability" component={PujariAvailabilityPage} />
      <Route path="/pujari/bank" component={PujariBankPage} />
      <Route path="/pujari/earnings" component={PujariEarningsPage} />
      <Route path="/pujari/referral" component={PujariReferralPage} />
      <Route path="/pujari/change-password" component={PujariChangePasswordPage} />
      <Route path="/pujari/support" component={PujariSupportPage} />
      <Route path="/pujari/support/:id" component={PujariSupportPage} />
      <Route path="/pujari/terms" component={PujariTermsPage} />
      <Route path="/support" component={SupportPage} />
      <Route path="/pujaris" component={PujariDashboard} />
      <Route path="/join/:token" component={JoinMeetPage} />
      <Route path="/book/:slug" component={Book} />
      <Route path="/my-bookings" component={MyBookings} />
      <Route path="/booking/:id" component={BookingReceipt} />
      <Route path="/booking-confirmation" component={BookingConfirmation} />
      <Route path="/payment/return" component={PaymentReturn} />
      <Route path="/payment/checkout" component={PaymentCheckout} />
      <Route path="/services/:slug" component={ServiceDetail} />
      <Route path="/services" component={Services} />
      <Route path="/seva/events/:id" component={SevaEventDetail} />
      <Route path="/seva/:serviceType" component={SevaHub} />
      <Route path="/seva" component={SevaHub} />
      <Route path="/astrology" component={Astrology} />
      <Route path="/news/:id" component={News} />
      <Route path="/news" component={News} />
      <Route path="/about" component={About} />
      <Route path="/contact" component={Contact} />

      {/* Private admin UI (secret path). Public /admin is blocked below. */}
      <Route path={`${ops}/head-ratings`} component={adminRoute(HeadRatingsPage)} />
      <Route path={`${ops}/permissions`} component={adminRoute(AdminPermissionsPage)} />
      <Route path={ops} component={adminRoute(AdminDashboard)} />
      <Route path={`${ops}/customers`} component={adminRoute(AdminCustomers)} />
      <Route path={`${ops}/pujaris/:id`} component={adminRoute(AdminPujariDetail)} />
      <Route path={`${ops}/pujaris`} component={adminRoute(AdminPujaris)} />
      <Route path={`${ops}/temples`} component={adminRoute(AdminTemples)} />
      <Route path={`${ops}/services`} component={adminRoute(AdminServices)} />
      <Route path={`${ops}/recommendations`} component={adminRoute(AdminRecommendations)} />
      <Route path={`${ops}/bulk-import`} component={adminRoute(AdminBulkImport)} />
      <Route path={`${ops}/bookings`} component={adminRoute(AdminBookings)} />
      <Route path={`${ops}/virtual-puja`} component={adminRoute(AdminVirtualPuja)} />
      <Route path={`${ops}/seva-events`} component={adminRoute(AdminSevaEvents)} />
      <Route path={`${ops}/muhurtham`} component={adminRoute(AdminMuhurtham)} />
      <Route path={`${ops}/settlements`} component={adminRoute(AdminSettlements)} />
      <Route path={`${ops}/invoices`} component={adminRoute(AdminInvoices)} />
      <Route path={`${ops}/security`} component={adminRoute(AdminSecurity)} />
      <Route path={`${ops}/payments`} component={adminRoute(AdminPayments)} />
      <Route path={`${ops}/reviews`} component={adminRoute(AdminReviews)} />
      <Route path={`${ops}/samagri`} component={adminRoute(AdminSamagri)} />
      <Route path={`${ops}/notifications`} component={adminRoute(AdminNotifications)} />
      <Route path={`${ops}/food`} component={adminRoute(AdminFood)} />
      <Route path={`${ops}/news`} component={adminRoute(AdminNews)} />
      <Route path={`${ops}/sections`} component={adminRoute(AdminSections)} />
      <Route path={`${ops}/promos`} component={adminRoute(AdminPromos)} />
      <Route path={`${ops}/profile`} component={adminRoute(AdminProfile)} />
      <Route path={`${ops}/settings`} component={adminRoute(AdminSettings)} />
      <Route path={`${ops}/pricing`} component={adminRoute(AdminPricingRules)} />
      <Route path={`${ops}/support`} component={adminRoute(AdminSupport)} />
      <Route path={`${ops}/support/:id`} component={adminRoute(AdminSupport)} />
      <Route path={`${ops}/legal`} component={adminRoute(AdminLegal)} />
      <Route path={`${ops}/email-templates`} component={adminRoute(AdminEmailTemplates)} />
      <Route path={`${ops}/sms-templates`} component={adminRoute(AdminSMSTemplates)} />
      <Route path={`${ops}/reports`} component={adminRoute(AdminReports)} />
      <Route path={`${ops}/insights`} component={adminRoute(AdminInsights)} />
      <Route path={`${ops}/account-deletions/:id`} component={adminRoute(AdminAccountDeletions)} />
      <Route path={`${ops}/account-deletions`} component={adminRoute(AdminAccountDeletions)} />
      <Route path={`${ops}/reports-queue/:id`} component={adminRoute(AdminReportsQueue)} />
      <Route path={`${ops}/reports-queue`} component={adminRoute(AdminReportsQueue)} />

      {/* Legacy public admin URLs → not found */}
      <Route path="/admin/:rest*" component={NotFound} />
      <Route path="/admin" component={NotFound} />

      <Route path="/404" component={NotFound} />
      <Route component={NotFound} />
    </Switch>
    </>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light" switchable>
        <AuthProvider>
          <LanguageSync />
          <AccountDeletionPendingListener />
          <FcmBootstrap />
          <ServiceAvailabilityProvider>
            <TooltipProvider>
              <LogoWatermark />
              <Toaster />
              <Router />
            </TooltipProvider>
          </ServiceAvailabilityProvider>
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
