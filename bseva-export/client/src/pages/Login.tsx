import Layout from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import PasswordInput from "@/components/PasswordInput";
import SuperAdminOtpForm, { type LoginChallenge } from "@/components/auth/SuperAdminOtpForm";
import OtpLoginForm from "@/components/auth/OtpLoginForm";
import { ACCOUNT_DELETION_PENDING, dashboardPath, loginApi, type AuthUser, type LoginPortal } from "@/lib/api";
import { usePublicConfig } from "@/hooks/usePublicConfig";
import { useAuth } from "@/_core/hooks/useAuth";
import { useI18n } from "@/i18n/I18nProvider";
import { errorKeyForCode } from "@bseva/locales";
import { useEffect, useRef, useState } from "react";
import { CaptchaField, isCaptchaError, type CaptchaHandle } from "@/components/BotProtection";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { LogIn } from "lucide-react";
import { safeReturnUrl } from "@/const";
import BSevaLogo from "@/components/BSevaLogo";

type LoginMethod = "password" | "email_otp" | "widget_otp";

export default function Login() {
  const [, setLocation] = useLocation();
  const { refresh, user, loading } = useAuth();
  const { t } = useI18n();
  const search = typeof window !== "undefined" ? window.location.search : "";
  const params = new URLSearchParams(search);
  const roleHint = params.get("role");
  const returnUrl = safeReturnUrl(params.get("returnUrl"));
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [challenge, setChallenge] = useState<LoginChallenge | null>(null);
  const [deletionPending, setDeletionPending] = useState<string | null>(null);
  const [needCaptcha, setNeedCaptcha] = useState(false);
  const captchaRef = useRef<CaptchaHandle>(null);
  const { config } = usePublicConfig();
  // The portal picks the Super Admin CAPTCHA switch; without one the server applies the stricter switch.
  const portal: LoginPortal | undefined =
    roleHint === "customer" || roleHint === "pujari" || roleHint === "admin" ? roleHint : undefined;
  const loginSwitchOn =
    portal === "admin"
      ? false
      : portal
        ? Boolean(config.captcha?.[`${portal}_login`])
        : Boolean(config.captcha?.customer_login || config.captcha?.pujari_login);
  const showCaptcha = portal !== "admin" && (needCaptcha || loginSwitchOn);
  // Password sign-in is always there. When the Super Admin turns on "Sign in with a code", customers and pujaris
  // can also sign in with a code on the chosen channel (email, or WhatsApp through the MSG91 widget). Admin sign-in
  // is always the password.
  const codeMethod: LoginMethod = config.otp_channel === "widget" ? "widget_otp" : "email_otp";
  // Optional second channel: offered inside the code form ("Didn't get the code? Send it to my email instead").
  const fallbackMethod: LoginMethod | null =
    config.otp_fallback === "widget" ? "widget_otp" : config.otp_fallback === "email" ? "email_otp" : null;
  const [useFallback, setUseFallback] = useState(false);
  const activeCodeMethod: LoginMethod = useFallback && fallbackMethod && fallbackMethod !== codeMethod ? fallbackMethod : codeMethod;
  const otherCodeMethod: LoginMethod | null = fallbackMethod && fallbackMethod !== codeMethod ? (useFallback ? codeMethod : fallbackMethod) : null;
  const methods: LoginMethod[] = portal === "admin" || !config.login_code ? ["password"] : ["password", activeCodeMethod];
  const [chosenMethod, setChosenMethod] = useState<LoginMethod | null>(null);
  const method: LoginMethod = chosenMethod && methods.includes(chosenMethod) ? chosenMethod : methods[0];
  const methodLabel: Record<LoginMethod, string> = {
    password: t("auth.password"),
    email_otp: t("auth.methodEmailOtp"),
    widget_otp: t("auth.methodWhatsapp"),
  };
  const otpChannel = { email_otp: "email", widget_otp: "widget" } as const;

  function goAfterLogin(role: string) {
    if (returnUrl && (role === "customer" || !roleHint || roleHint === "customer")) {
      setLocation(returnUrl);
      return;
    }
    setLocation(dashboardPath(role));
  }

  useEffect(() => {
    if (!loading && user) goAfterLogin(user.role);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, loading]);

  useEffect(() => {
    setIdentifier("");
    setPassword("");
    setChosenMethod(null);
    setUseFallback(false);
  }, [roleHint]);

  async function finishLogin(signedIn: AuthUser) {
    const roleOk =
      !roleHint ||
      signedIn.role === roleHint ||
      (roleHint === "pujari" && signedIn.role === "head_pujari") ||
      (roleHint === "admin" && (signedIn.role === "admin" || signedIn.role === "super_admin"));
    if (!roleOk) {
      toast.error(t("auth.wrongRole", { expected: roleHint, actual: signedIn.role }));
    }
    await refresh();
    toast.success(t("auth.welcomeName", { name: signedIn.name }));
    goAfterLogin(signedIn.role);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setDeletionPending(null);
    try {
      const out = await loginApi(identifier, password, showCaptcha ? captchaRef.current?.values() : undefined, portal);
      if (out.otp_required && out.challenge_token) {
        setPassword("");
        setChallenge({ token: out.challenge_token, emailHint: out.email_hint || "your email" });
        return;
      }
      await finishLogin(out.user as AuthUser);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === ACCOUNT_DELETION_PENDING) {
        setPassword("");
        setDeletionPending((err as Error)?.message || "This account is scheduled for deletion.");
        return;
      }
      if (showCaptcha) captchaRef.current?.refresh();
      if (isCaptchaError(code)) setNeedCaptcha(true);
      const key = errorKeyForCode(code);
      toast.error(key ? t(key) : (err as Error)?.message || t("errors.loginFailed"));
    } finally {
      setPending(false);
    }
  }

  const portalLabel =
    roleHint === "customer"
      ? t("auth.customerLogin")
      : roleHint === "pujari"
        ? t("auth.pujariLogin")
        : t("auth.loginTitle");
  const portalDescription =
    roleHint === "customer"
      ? t("auth.customerLoginDescription")
      : roleHint === "pujari"
        ? t("auth.pujariLoginDescription")
        : t("auth.loginDesc");

  const footer = (
    <>
      <p className="text-sm text-center text-muted-foreground">
        {t("auth.newToBseva")}{" "}
        <Link
          href={
            (() => {
              const p = new URLSearchParams();
              if (roleHint) p.set("role", roleHint);
              if (returnUrl) p.set("returnUrl", returnUrl);
              const q = p.toString();
              return q ? `/register?${q}` : "/register";
            })()
          }
          className="text-primary font-semibold"
        >
          {t("mobile.createAccount")}
        </Link>
      </p>
      <p className="text-sm text-center">
        <Link href="/" className="text-muted-foreground hover:text-primary">{t("auth.backHome")}</Link>
      </p>
      <p className="text-xs text-center text-muted-foreground">
        By signing in you agree to our{" "}
        <Link href={roleHint === "pujari" ? "/pujari-terms" : "/customer-terms"} className="underline hover:text-primary">
          Terms
        </Link>{" "}
        and{" "}
        <Link href="/privacy-policy" className="underline hover:text-primary">
          Privacy Policy
        </Link>
        .
      </p>
    </>
  );

  return (
    <Layout publicOnly>
      <div className="min-h-[70vh] flex items-center justify-center py-16 px-4 bg-gradient-to-b from-secondary/30 to-background">
        <Card className="w-full max-w-md border-border shadow-lg">
          <CardHeader>
            <div className="flex justify-center mb-2">
              <BSevaLogo variant="full" size="lg" />
            </div>
            <CardTitle className="text-2xl text-foreground text-center">{portalLabel}</CardTitle>
            <CardDescription className="leading-relaxed text-pretty text-center">
              {portalDescription}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!challenge && methods.length > 1 ? (
              <div className="mb-5">
                <p className="mb-2 text-sm text-muted-foreground">{t("auth.signInWith")}</p>
                <div role="tablist" className="grid gap-1 rounded-lg bg-muted p-1" style={{ gridTemplateColumns: `repeat(${methods.length}, minmax(0, 1fr))` }}>
                  {methods.map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="tab"
                      aria-selected={method === m}
                      onClick={() => {
                        setChosenMethod(m);
                        if (m === "password") setUseFallback(false);
                      }}
                      className={
                        "rounded-md px-2 py-1.5 text-sm font-medium transition-colors " +
                        (method === m ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")
                      }
                    >
                      {methodLabel[m]}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {challenge ? (
              <SuperAdminOtpForm challenge={challenge} onDone={finishLogin} onBack={() => setChallenge(null)} />
            ) : method !== "password" ? (
              <div className="space-y-4">
                <OtpLoginForm
                  channel={otpChannel[method as "email_otp" | "widget_otp"]}
                  portal={portal === "customer" || portal === "pujari" ? portal : undefined}
                  onDone={finishLogin}
                  fallback={otherCodeMethod ? otpChannel[otherCodeMethod as "email_otp" | "widget_otp"] : null}
                  onUseFallback={() => {
                    setUseFallback((v) => !v);
                    setChosenMethod(otherCodeMethod);
                  }}
                />
                {footer}
              </div>
            ) : (
            <form key={roleHint || "default"} className="space-y-4" onSubmit={onSubmit} autoComplete="off">
              <div className="space-y-2">
                <Label htmlFor="identifier">{t("auth.emailOrPhone")}</Label>
                <Input
                  id="identifier"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  required
                  autoComplete="off"
                  name="bseva-login-id"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">{t("auth.password")}</Label>
                <PasswordInput
                  id="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                  name="bseva-login-password"
                />
                {/* Self-service reset is for customers and pujaris; admins reset through a Super Admin. */}
                {roleHint !== "admin" ? (
                  <div className="text-right">
                    <Link href="/forgot-password" className="text-sm text-primary hover:underline">
                      {t("auth.forgotPassword")}
                    </Link>
                  </div>
                ) : null}
              </div>
              {deletionPending ? (
                <div
                  role="alert"
                  className="rounded-md border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950 dark:border-amber-500/50 dark:bg-amber-500/10 dark:text-amber-100"
                >
                  <p>{deletionPending}</p>
                  <Link href="/delete-account?cancel=1" className="mt-2 inline-block font-semibold text-primary underline">
                    Cancel Deletion
                  </Link>
                </div>
              ) : null}
              {showCaptcha ? <CaptchaField ref={captchaRef} purpose="login" disabled={pending} /> : null}
              <Button type="submit" className="w-full bg-primary text-primary-foreground hover:bg-primary/90" disabled={pending}>
                <LogIn className="w-4 h-4 mr-2" />
                {pending ? t("auth.loggingIn") : t("auth.login")}
              </Button>
              {footer}
            </form>
            )}
          </CardContent>
        </Card>
      </div>
    </Layout>
  );
}
