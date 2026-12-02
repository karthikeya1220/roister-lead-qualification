import { parseRegistrableHost } from "./domain.js";

const FIRST_NAME_PREFIX_RE = /^(?:dr|prof|professor|mr|mrs|ms|miss|sir)\.?(?=\s|$)/i;
// Keep Unicode letters, combining marks, spaces, hyphens, and apostrophes
const NON_NAME_CHAR_RE = /[^\p{L}\p{M}\s'-]/gu;

const COMPANY_SUFFIX_RE =
  /(?:,?\s+(?:pte\.?\s*ltd\.?|co\.?,?\s*ltd\.?|pty\.?\s*ltd\.?|ltd\.?|inc\.?|llc\.?|llp\.?|lp\.?|corp\.?|corporation|gmbh|s\.a\.?|b\.v\.?|plc\.?|ag|sarl))+$/i;

const HEADLINE_SPLIT_RE = /\s+(?:-|—|–|\|)\s+/;

function stripDisallowedNameChars(input: string): { cleaned: string; removedSymbol: boolean } {
  const withoutSymbols = input.replace(NON_NAME_CHAR_RE, " ");
  const collapsed = withoutSymbols.replace(/\s+/g, " ").trim();
  const originalCollapsed = input.replace(/\s+/g, " ").trim();
  return {
    cleaned: collapsed,
    removedSymbol: collapsed !== originalCollapsed,
  };
}

/**
 * Cleans a person's first name per assignment rules:
 * - Strips emojis/symbols
 * - Strips prefixes (Dr, Prof, Professor, Mr, Mrs, Ms, Miss, Sir, with or without period)
 * - If a prefix or symbol was removed and >1 word remains, keeps only the first word.
 */
export function cleanFirstName(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";

  const { cleaned: withoutSymbols, removedSymbol } = stripDisallowedNameChars(trimmed);
  let current = withoutSymbols;
  let removedPrefix = false;

  while (FIRST_NAME_PREFIX_RE.test(current)) {
    current = current.replace(FIRST_NAME_PREFIX_RE, "").trim();
    removedPrefix = true;
  }

  current = current.replace(/\s+/g, " ").trim();
  if (!current) return "";

  if (removedPrefix || removedSymbol) {
    const words = current.split(" ").filter(Boolean);
    if (words.length > 1) {
      return words[0] ?? "";
    }
  }

  return current;
}

/**
 * Cleans a person's last name by removing emojis/symbols and normalizing whitespace.
 */
export function cleanLastName(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  return stripDisallowedNameChars(trimmed).cleaned;
}

/**
 * Cleans Full Name while preserving raw values separately.
 */
export function cleanFullName(
  rawFullName: string | null | undefined,
  cleanedFirst: string,
  cleanedLast: string
): string {
  const trimmed = (rawFullName ?? "").trim();
  if (!trimmed) return "";
  const combined = [cleanedFirst, cleanedLast].filter(Boolean).join(" ").trim();
  if (combined) return combined;

  // Fallback when First/Last Name were blank: strip prefixes & symbols without first-word truncation
  let current = stripDisallowedNameChars(trimmed).cleaned;
  while (FIRST_NAME_PREFIX_RE.test(current)) {
    current = current.replace(FIRST_NAME_PREFIX_RE, "").trim();
  }
  return current.replace(/\s+/g, " ").trim();
}

/**
 * Cleans a company name:
 * - Handles parenthetical full-name expansions like "TFWW, Inc (TForce Worldwide)" -> "TForce Worldwide"
 * - Strips trailing headlines (" - Powered by AI")
 * - Strips corporate suffixes (Ltd, Pte Ltd, Co Ltd, Inc, LLC, LLP, etc.) and trademark symbols.
 */
export function cleanCompanyName(raw: string | null | undefined): string {
  let current = (raw ?? "").trim();
  if (!current) return "";

  // Strip trademark/copyright symbols
  current = current.replace(/[®™©]/g, "").trim();

  // Check for "ShortName, Inc (Expanded Company Name)" pattern
  const parenMatch = current.match(/^(.+?)\s*\(([^()]{3,})\)\s*$/);
  if (parenMatch) {
    const beforeParen = parenMatch[1]?.trim() ?? "";
    const insideParen = parenMatch[2]?.trim() ?? "";
    // If prefix has a corporate suffix or is short/acronym-like, prefer the expanded parenthetical name
    if (COMPANY_SUFFIX_RE.test(beforeParen) || beforeParen.length <= 12) {
      current = insideParen;
    } else {
      current = beforeParen;
    }
  }

  // Strip extra headlines ("Company Name - Powered by AI" -> "Company Name")
  const headlineParts = current.split(HEADLINE_SPLIT_RE);
  if (headlineParts.length > 1 && (headlineParts[0]?.trim().length ?? 0) >= 2) {
    current = headlineParts[0]!.trim();
  }

  // Strip trailing corporate suffixes (repeat in case of stacked suffixes)
  let prev: string;
  do {
    prev = current;
    current = current.replace(COMPANY_SUFFIX_RE, "").trim();
  } while (current !== prev);

  // Clean trailing punctuation & whitespace
  current = current.replace(/[,\s]+$/g, "").replace(/\s+/g, " ").trim();
  return current;
}

/**
 * Builds a safe company deduplication key that never merges unrelated companies.
 * Only deduplicates when a valid non-third-party website domain is present.
 */
export function buildCompanyDedupeKey(
  rawCompanyName: string | null | undefined,
  companyWebsite: string | null | undefined,
  rowNumber: number
): string {
  const cleaned = cleanCompanyName(rawCompanyName).toLowerCase();
  const webParsed = parseRegistrableHost(companyWebsite);
  if (cleaned && webParsed.root && !webParsed.isThirdParty) {
    return `${cleaned}|${webParsed.root}`;
  }
  return `row:${rowNumber}`;
}
