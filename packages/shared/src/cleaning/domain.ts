import { parse } from "tldts";

export type DomainCheckOutcome = "match" | "mismatch" | "review";

export interface DomainValidationResult {
  status: DomainCheckOutcome;
  emailRoot: string | null;
  webRoot: string | null;
  reason: string;
}

export const THIRD_PARTY_HOSTS = new Set([
  "linktr.ee",
  "linkedin.com",
  "facebook.com",
  "instagram.com",
  "x.com",
  "twitter.com",
  "youtube.com",
  "github.com",
  "medium.com",
  "bit.ly",
  "tinyurl.com",
  "notion.site",
]);

const GENERIC_LABELS = new Set([
  "mail",
  "web",
  "app",
  "site",
  "cloud",
  "online",
  "group",
  "tech",
  "digital",
  "media",
  "solutions",
  "services",
]);

export function parseRegistrableHost(rawUrlOrHost: string | null | undefined): {
  root: string | null;
  label: string | null;
  isThirdParty: boolean;
} {
  const trimmed = (rawUrlOrHost ?? "").trim();
  if (!trimmed) return { root: null, label: null, isThirdParty: false };

  let hostname = trimmed;
  if (trimmed.includes("://") || trimmed.includes("/")) {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      hostname = new URL(withProto).hostname;
    } catch {
      return { root: null, label: null, isThirdParty: false };
    }
  }

  const parsed = parse(hostname);
  if (!parsed.domain || !parsed.isIcann) {
    return { root: null, label: null, isThirdParty: false };
  }

  const root = parsed.domain.toLowerCase();
  const label = (parsed.domainWithoutSuffix ?? "").toLowerCase();
  return {
    root,
    label: label || null,
    isThirdParty: THIRD_PARTY_HOSTS.has(root),
  };
}

/**
 * Deterministic domain validation with explicit match / mismatch / review outcomes.
 * Never delegates domain ownership to an LLM.
 */
export function validateDomainMatch(
  normalizedEmail: string,
  companyWebsite: string | null | undefined
): DomainValidationResult {
  const emailHost = normalizedEmail.split("@")[1]?.toLowerCase() ?? "";
  const emailParsed = parseRegistrableHost(emailHost);
  const webParsed = parseRegistrableHost(companyWebsite);

  // Missing, unparseable, or third-party website -> review (never auto-pass)
  if (!webParsed.root || webParsed.isThirdParty) {
    return {
      status: "review",
      emailRoot: emailParsed.root,
      webRoot: webParsed.root,
      reason: webParsed.isThirdParty
        ? `Company website is a third-party host (${webParsed.root})`
        : "Missing or unparseable company website",
    };
  }

  if (!emailParsed.root || !emailParsed.label || !webParsed.label) {
    return {
      status: "mismatch",
      emailRoot: emailParsed.root,
      webRoot: webParsed.root,
      reason: "Invalid email domain",
    };
  }

  // Exact registrable domain match (includes subdomains like mail.acme.com vs www.acme.com)
  if (emailParsed.root === webParsed.root) {
    return {
      status: "match",
      emailRoot: emailParsed.root,
      webRoot: webParsed.root,
      reason: "Exact registrable domain match",
    };
  }

  // Different TLD with exact second-level label equality (e.g. pat@acme.io vs acme.com, fset.ca vs fset.inc)
  if (
    emailParsed.label === webParsed.label &&
    emailParsed.label.length >= 3 &&
    !GENERIC_LABELS.has(emailParsed.label)
  ) {
    return {
      status: "match",
      emailRoot: emailParsed.root,
      webRoot: webParsed.root,
      reason: `Same domain label across different TLDs (${emailParsed.root} vs ${webParsed.root})`,
    };
  }

  // Partial/token overlap -> review (similar tokens alone never establish ownership)
  const [shorter, longer] =
    emailParsed.label.length <= webParsed.label.length
      ? [emailParsed.label, webParsed.label]
      : [webParsed.label, emailParsed.label];
  let commonPrefix = 0;
  while (
    commonPrefix < shorter.length &&
    shorter[commonPrefix] === longer[commonPrefix]
  ) {
    commonPrefix++;
  }
  if ((shorter.length >= 5 && longer.includes(shorter)) || commonPrefix >= 6) {
    return {
      status: "review",
      emailRoot: emailParsed.root,
      webRoot: webParsed.root,
      reason: `Partial domain token overlap requires review (${emailParsed.root} vs ${webParsed.root})`,
    };
  }

  return {
    status: "mismatch",
    emailRoot: emailParsed.root,
    webRoot: webParsed.root,
    reason: `Email domain ${emailParsed.root} does not match company domain ${webParsed.root}`,
  };
}
