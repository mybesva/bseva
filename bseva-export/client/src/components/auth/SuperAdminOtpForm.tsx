import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  completeLoginOtp,
  enrollTotp,
  resendLoginOtp,
  type AuthUser,
  type LoginOut,
  type TotpEnrollment,
} from "@/lib/api";
import { toast } from "sonner";

export type LoginChallenge = {
  token: string;
  emailHint: string;
  /** "totp": the code comes from the authenticator app. "email": a code was emailed. */
  method: "email" | "totp";
  /** The authenticator app is set up right after the emailed code. */
  setupRequired: boolean;
};

export function challengeFromLogin(out: LoginOut): LoginChallenge {
  return {
    token: out.challenge_token || "",
    emailHint: out.email_hint || "your email",
    method: out.method === "totp" ? "totp" : "email",
    setupRequired: Boolean(out.totp_setup_required),
  };
}

type Done = (user: AuthUser) => void | Promise<void>;

const sixDigits = (v: string) => v.replace(/\D/g, "").slice(0, 6);

/** Second step of Super Admin sign-in: the authenticator app code, or the emailed code followed by app setup. */
export default function SuperAdminOtpForm({
  challenge,
  onDone,
  onBack,
}: {
  challenge: LoginChallenge;
  onDone: Done;
  onBack: () => void;
}) {
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [saved, setSaved] = useState<{ user: AuthUser; codes: string[] } | null>(null);

  if (saved) return <RecoveryCodes codes={saved.codes} onContinue={() => onDone(saved.user)} />;
  if (enrollment)
    return (
      <TotpSetup
        enrollment={enrollment}
        onSaved={(user, codes) => setSaved({ user, codes })}
        onBack={onBack}
      />
    );
  if (challenge.method === "totp") return <TotpCode challenge={challenge} onDone={onDone} onBack={onBack} />;
  return <EmailCode challenge={challenge} onDone={onDone} onSetup={setEnrollment} onBack={onBack} />;
}

function EmailCode({
  challenge,
  onDone,
  onSetup,
  onBack,
}: {
  challenge: LoginChallenge;
  onDone: Done;
  onSetup: (e: TotpEnrollment) => void;
  onBack: () => void;
}) {
  const [otp, setOtp] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    try {
      const out = await completeLoginOtp(challenge.token, otp, true);
      if (out.totp_enrollment) onSetup(out.totp_enrollment);
      else if (out.user) await onDone(out.user);
    } catch (err: any) {
      toast.error(err?.message || "Could not verify the OTP");
      setOtp("");
      if (err?.code === "LOGIN_EXPIRED") onBack();
    } finally {
      setPending(false);
    }
  }

  async function resend() {
    try {
      await resendLoginOtp(challenge.token);
      toast.success(`A new OTP was sent to ${challenge.emailHint}`);
    } catch (err: any) {
      toast.error(err?.message || "Could not send the OTP");
    }
  }

  return (
    <form className="space-y-4" onSubmit={submit} autoComplete="off">
      <p className="text-sm text-muted-foreground">
        Enter the 6-digit OTP sent to <strong>{challenge.emailHint}</strong>. It is valid for 5 minutes.
        {challenge.setupRequired ? " Next, you will set up an authenticator app for future sign-ins." : null}
      </p>
      <div className="space-y-2">
        <Label htmlFor="login-otp">One-Time Password</Label>
        <Input
          id="login-otp"
          value={otp}
          onChange={(e) => setOtp(sixDigits(e.target.value))}
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          autoFocus
        />
      </div>
      <Button type="submit" className="w-full bg-primary text-primary-foreground hover:bg-primary/90" disabled={pending || otp.length !== 6}>
        {pending ? "Verifying…" : "Verify OTP"}
      </Button>
      <div className="flex justify-between text-sm">
        <button type="button" className="text-muted-foreground underline" onClick={onBack}>
          Back
        </button>
        <button type="button" className="text-primary underline" onClick={() => void resend()}>
          Resend OTP
        </button>
      </div>
    </form>
  );
}

function TotpCode({ challenge, onDone, onBack }: { challenge: LoginChallenge; onDone: Done; onBack: () => void }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const ready = useRecovery ? code.replace(/[^a-z0-9]/gi, "").length === 10 : code.length === 6;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    try {
      const out = await completeLoginOtp(challenge.token, code.trim());
      if (useRecovery && out.recovery_codes_left !== undefined) {
        const left = out.recovery_codes_left;
        toast.warning(
          left === 0
            ? "That was your last recovery code. Ask for your authenticator to be reset before you lose access."
            : `Recovery code used. ${left} left.`,
        );
      }
      if (out.user) await onDone(out.user);
    } catch (err: any) {
      toast.error(err?.message || "Could not verify the code");
      setCode("");
      if (err?.code === "LOGIN_EXPIRED") onBack();
    } finally {
      setPending(false);
    }
  }

  function switchMode() {
    setUseRecovery((v) => !v);
    setCode("");
  }

  return (
    <form className="space-y-4" onSubmit={submit} autoComplete="off">
      <p className="text-sm text-muted-foreground">
        {useRecovery
          ? "Enter one of the recovery codes you saved when you set up your authenticator app. Each code works once."
          : "Open your authenticator app (Microsoft Authenticator, Google Authenticator, …) and enter the 6-digit code shown for BSeva."}
      </p>
      <div className="space-y-2">
        <Label htmlFor="login-totp">{useRecovery ? "Recovery code" : "Authenticator code"}</Label>
        <Input
          id="login-totp"
          value={code}
          onChange={(e) => setCode(useRecovery ? e.target.value.slice(0, 16) : sixDigits(e.target.value))}
          inputMode={useRecovery ? "text" : "numeric"}
          autoComplete="one-time-code"
          placeholder={useRecovery ? "abcde-fghjk" : undefined}
          required
          autoFocus
        />
      </div>
      <Button type="submit" className="w-full bg-primary text-primary-foreground hover:bg-primary/90" disabled={pending || !ready}>
        {pending ? "Verifying…" : "Verify"}
      </Button>
      <div className="flex justify-between text-sm">
        <button type="button" className="text-muted-foreground underline" onClick={onBack}>
          Back
        </button>
        <button type="button" className="text-primary underline" onClick={switchMode}>
          {useRecovery ? "Use authenticator code" : "Use a recovery code"}
        </button>
      </div>
    </form>
  );
}

function TotpSetup({
  enrollment,
  onSaved,
  onBack,
}: {
  enrollment: TotpEnrollment;
  onSaved: (user: AuthUser, codes: string[]) => void;
  onBack: () => void;
}) {
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const grouped = enrollment.secret.replace(/(.{4})/g, "$1 ").trim();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    try {
      const out = await enrollTotp(enrollment.enroll_token, code);
      onSaved(out.user, out.recovery_codes);
    } catch (err: any) {
      toast.error(err?.message || "Could not verify the code");
      setCode("");
      if (err?.code === "LOGIN_EXPIRED") onBack();
    } finally {
      setPending(false);
    }
  }

  async function copySecret() {
    try {
      await navigator.clipboard.writeText(enrollment.secret);
      toast.success("Key copied");
    } catch {
      toast.error("Could not copy. Select the key and copy it instead.");
    }
  }

  return (
    <form className="space-y-4" onSubmit={submit} autoComplete="off">
      <div className="space-y-1">
        <p className="font-medium">Set up your authenticator app</p>
        <p className="text-sm text-muted-foreground">
          From now on, Super Admin sign-in uses a code from an authenticator app instead of email. In Microsoft
          Authenticator or Google Authenticator, add an account and scan this QR code.
        </p>
      </div>
      <div className="flex justify-center">
        <img
          src={enrollment.qr_svg}
          alt="QR code to add BSeva to your authenticator app"
          className="h-48 w-48 rounded-md border bg-white p-1"
        />
      </div>
      <div className="space-y-1 text-sm">
        <p className="text-muted-foreground">Can't scan it? Choose "enter a setup key" in the app and type:</p>
        <div className="flex items-center gap-2">
          <code className="flex-1 select-all break-all rounded bg-muted px-2 py-1 font-mono text-xs">{grouped}</code>
          <Button type="button" variant="outline" size="sm" onClick={() => void copySecret()}>
            Copy
          </Button>
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="setup-totp">Enter the 6-digit code the app now shows</Label>
        <Input
          id="setup-totp"
          value={code}
          onChange={(e) => setCode(sixDigits(e.target.value))}
          inputMode="numeric"
          autoComplete="one-time-code"
          required
        />
      </div>
      <Button type="submit" className="w-full bg-primary text-primary-foreground hover:bg-primary/90" disabled={pending || code.length !== 6}>
        {pending ? "Verifying…" : "Turn on and sign in"}
      </Button>
      <p className="text-xs text-muted-foreground">This setup expires in {enrollment.expires_in_minutes} minutes.</p>
      <div className="text-sm">
        <button type="button" className="text-muted-foreground underline" onClick={onBack}>
          Back
        </button>
      </div>
    </form>
  );
}

function RecoveryCodes({ codes, onContinue }: { codes: string[]; onContinue: () => void | Promise<void> }) {
  const [confirmed, setConfirmed] = useState(false);
  const text = codes.join("\n");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Recovery codes copied");
    } catch {
      toast.error("Could not copy. Select the codes and copy them instead.");
    }
  }

  function download() {
    const blob = new Blob([`BSeva Super Admin recovery codes\nEach code works once.\n\n${text}\n`], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "bseva-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="font-medium">Save your recovery codes</p>
        <p className="text-sm text-muted-foreground">
          If you lose your phone, sign in with one of these codes instead of the app code. Each code works once.
          Keep them somewhere safe. <strong>They won't be shown again.</strong>
        </p>
      </div>
      <ul className="grid grid-cols-2 gap-2 rounded-md border bg-muted p-3 font-mono text-sm select-all">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={() => void copy()}>
          Copy
        </Button>
        <Button type="button" variant="outline" className="flex-1" onClick={download}>
          Download
        </Button>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        I've saved these codes
      </label>
      <Button
        type="button"
        className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
        disabled={!confirmed}
        onClick={() => void onContinue()}
      >
        Continue
      </Button>
    </div>
  );
}
