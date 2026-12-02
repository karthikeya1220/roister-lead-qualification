import { parse } from "tldts";

export const PERSONAL_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "ymail.com",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "protonmail.com",
  "proton.me",
]);

const EMAIL_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function normalizeEmail(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

export function isValidEmailFormat(normalizedEmail: string): boolean {
  if (!normalizedEmail || normalizedEmail.length > 320) return false;
  if (normalizedEmail.includes("..")) return false;
  if (!EMAIL_REGEX.test(normalizedEmail)) return false;
  const [, domain] = normalizedEmail.split("@");
  if (!domain) return false;
  const tld = domain.split(".").pop();
  return Boolean(tld && tld.length >= 2);
}

export function extractDomainFromUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withProto);
    const parsed = parse(url.hostname);
    return parsed.domain ?? url.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return null;
  }
}

export function checkPersonalEmail(
  normalizedEmail: string,
  companyWebsite: string | null | undefined
): "passed" | "dropped" {
  const emailDomain = normalizedEmail.split("@")[1]?.toLowerCase() ?? "";
  if (!PERSONAL_EMAIL_DOMAINS.has(emailDomain)) {
    return "passed";
  }
  const companyRoot = extractDomainFromUrl(companyWebsite);
  // Exception: company domain is the same as the email provider (e.g. jane@gmail.com + gmail.com)
  if (companyRoot && companyRoot.toLowerCase() === emailDomain) {
    return "passed";
  }
  return "dropped";
}
