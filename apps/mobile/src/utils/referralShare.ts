import { resolveWebBase } from "@/utils/webLinks";

export type ReferralRole = "customer" | "pujari";

/**
 * Website sign-up link with the referral code filled in, same format as the website's own share buttons
 * (bseva-export/client/src/lib/customerReferralShare.ts, pujariReferralShare.ts). QA apps link to qa.b-seva.com.
 */
export function referralSignupUrl(code: string, role: ReferralRole): string {
  // www.b-seva.com only redirects to b-seva.com, so share the final address.
  const base = resolveWebBase().replace(/^https:\/\/www\./i, "https://");
  return `${base}/register?role=${role}&referral_code=${encodeURIComponent(code.trim())}`;
}

/** `text` is the translated "join with my code" line; the link goes on its own line so chat apps make it tappable. */
export function referralShareMessage(text: string, code: string, role: ReferralRole): string {
  return `${text}\n\n${referralSignupUrl(code, role)}`;
}
