import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCompanyDedupeKey,
  checkPersonalEmail,
  cleanCompanyName,
  cleanFirstName,
  isValidEmailFormat,
  normalizeEmail,
  validateDomainMatch,
} from "../index.js";

function parseSimpleCsv(text: string): Array<Record<string, string>> {
  const clean = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }

  const headers = rows[0] ?? [];
  return rows.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] ?? "";
    });
    return obj;
  });
}

describe("sample CSV integration & 30k scale benchmark", () => {
  it("reconciles exact preprocessing and post-fit counts on references/roister_market_research_mixed.csv", () => {
    const csvPath = resolve(
      process.cwd(),
      "../../references/roister_market_research_mixed.csv"
    );
    const raw = readFileSync(csvPath, "utf8");
    const records = parseSimpleCsv(raw);

    expect(records.length).toBe(337);

    const seen = new Set<string>();
    const companyKeys = new Set<string>();
    let blank = 0;
    let malformed = 0;
    let duplicate = 0;
    let passed = 0;
    let personalDropped = 0;
    let domainMatch = 0;
    let domainReview = 0;
    let domainMismatch = 0;

    records.forEach((rec, idx) => {
      const email = normalizeEmail(rec["Email"]);
      if (!email) {
        blank++;
        return;
      }
      if (!isValidEmailFormat(email)) {
        malformed++;
        return;
      }
      if (seen.has(email)) {
        duplicate++;
        return;
      }
      seen.add(email);
      passed++;

      companyKeys.add(
        buildCompanyDedupeKey(rec["Company Name"], rec["Company Website"], idx + 2)
      );

      const personal = checkPersonalEmail(email, rec["Company Website"]);
      if (personal === "dropped") {
        personalDropped++;
        return;
      }

      const dom = validateDomainMatch(email, rec["Company Website"]);
      if (dom.status === "match") domainMatch++;
      else if (dom.status === "review") domainReview++;
      else domainMismatch++;
    });

    expect(blank).toBe(114);
    expect(malformed).toBe(6);
    expect(duplicate).toBe(7);
    expect(passed).toBe(210);
    expect(blank + malformed + duplicate + passed).toBe(337);
    expect(personalDropped).toBe(3); // 3 dropped (acme.com) + 3 kept (gmail.com exception)
    expect(personalDropped + domainMatch + domainReview + domainMismatch).toBe(210);
    expect(companyKeys.size).toBeLessThan(passed);
  });

  it("processes 30,000 synthetic leads deterministically in under 2 seconds", () => {
    const start = Date.now();
    const seen = new Set<string>();
    let qualified = 0;

    for (let i = 0; i < 30_000; i++) {
      const email = normalizeEmail(`lead${i}@acme${i % 500}.com`);
      if (!isValidEmailFormat(email) || seen.has(email)) continue;
      seen.add(email);
      const personal = checkPersonalEmail(email, `https://acme${i % 500}.com`);
      const dom = validateDomainMatch(email, `https://acme${i % 500}.com`);
      const fn = cleanFirstName("Dr. Jane Doe");
      const cn = cleanCompanyName("Acme Corp, Inc.");
      if (personal === "passed" && dom.status === "match" && fn && cn) {
        qualified++;
      }
    }

    const elapsedMs = Date.now() - start;
    expect(qualified).toBe(30_000);
    expect(elapsedMs).toBeLessThan(2000);
  });
});
