import { describe, expect, it } from "vitest";
import {
  buildCompanyDedupeKey,
  checkPersonalEmail,
  cleanCompanyName,
  cleanFirstName,
  cleanFullName,
  cleanLastName,
  isValidEmailFormat,
  normalizeEmail,
  validateDomainMatch,
} from "../index.js";

describe("email normalization & validation", () => {
  it("normalizes whitespace and casing", () => {
    expect(normalizeEmail("  DUPLICATE@ACME.COM  ")).toBe("duplicate@acme.com");
  });

  it("rejects blank and malformed emails from sample CSV", () => {
    expect(isValidEmailFormat("")).toBe(false);
    expect(isValidEmailFormat("not-an-email")).toBe(false);
    expect(isValidEmailFormat("a@b")).toBe(false);
    expect(isValidEmailFormat("b@b")).toBe(false);
    expect(isValidEmailFormat("yev@terasky.com")).toBe(true);
  });

  it("drops personal emails except when company domain matches provider", () => {
    expect(checkPersonalEmail("jane@gmail.com", "https://acme.com")).toBe("dropped");
    expect(checkPersonalEmail("jane@gmail.com", "https://gmail.com")).toBe("passed");
    expect(checkPersonalEmail("john@proton.me", "https://example.com")).toBe("dropped");
    expect(checkPersonalEmail("john@acme.com", "https://acme.com")).toBe("passed");
  });
});

describe("deterministic domain validation", () => {
  it("matches exact registrable domains and subdomains", () => {
    expect(validateDomainMatch("yev@terasky.com", "http://www.terasky.com").status).toBe("match");
    expect(validateDomainMatch("john@acme.com", "https://mail.acme.com").status).toBe("match");
  });

  it("matches different TLDs when exact second-level label matches", () => {
    expect(validateDomainMatch("pat@acme.io", "https://acme.com").status).toBe("match");
    expect(validateDomainMatch("jason.lava@fset.ca", "https://fset.inc").status).toBe("match");
  });

  it("sends missing or third-party websites to review (never auto-passes)", () => {
    expect(validateDomainMatch("howiszak@filtec.com", "https://linktr.ee/filtec").status).toBe("review");
    expect(validateDomainMatch("user@company.com", "").status).toBe("review");
  });

  it("sends partial token overlap to review (never auto-passes)", () => {
    expect(validateDomainMatch("steve@adapttechteam.com", "https://go.adapttechnology.com").status).toBe("review");
    expect(validateDomainMatch("mwhiteside@certifiedpower.com", "https://certifiedpowersolutions.com").status).toBe("review");
  });

  it("marks unrelated domains as mismatch", () => {
    expect(validateDomainMatch("lee@otherco.com", "https://acme.com").status).toBe("mismatch");
    expect(validateDomainMatch("laura@subscribeit.com", "https://allbluesolutions.com").status).toBe("mismatch");
  });
});

describe("person and company name cleaning", () => {
  it("cleans first name prefixes, emojis, and applies first-word retention only when stripped", () => {
    expect(cleanFirstName("Dr. Jane")).toBe("Jane");
    expect(cleanFirstName("Prof. John")).toBe("John");
    expect(cleanFirstName("Dr. Mary Ann")).toBe("Mary");
    expect(cleanFirstName("Jane Smith")).toBe("Jane Smith");
    expect(cleanFirstName("🚀 Alice Bob")).toBe("Alice");
    expect(cleanFirstName("לימור")).toBe("לימור");
  });

  it("cleans last name and full name", () => {
    expect(cleanLastName("De La Cruz ✨")).toBe("De La Cruz");
    expect(cleanFullName("Dr. Mary Ann Smith", "Mary", "Smith")).toBe("Mary Smith");
    expect(cleanFullName("Dr. Jane Smith", "", "")).toBe("Jane Smith");
    expect(cleanFullName("", "Jane", "Smith")).toBe("");
  });

  it("cleans company suffixes, headlines, trademarks, and parentheticals", () => {
    expect(cleanCompanyName("Forceget Supply Chain Logistics - Powered by AI")).toBe(
      "Forceget Supply Chain Logistics"
    );
    expect(cleanCompanyName("TFWW, Inc (TForce Worldwide)")).toBe("TForce Worldwide");
    expect(cleanCompanyName("Acme Inc")).toBe("Acme");
    expect(cleanCompanyName("Northwind LLC")).toBe("Northwind");
    expect(cleanCompanyName("Example Ltd.")).toBe("Example");
    expect(cleanCompanyName("Automated Logistics Systems, LLC.")).toBe("Automated Logistics Systems");
    expect(cleanCompanyName("Quantum Outsourcing Group®")).toBe("Quantum Outsourcing Group");
  });

  it("builds safe company dedupe keys without merging missing/third-party websites", () => {
    expect(buildCompanyDedupeKey("Acme Inc", "https://acme.com", 3)).toBe("acme|acme.com");
    expect(buildCompanyDedupeKey("Unknown Co", "", 10)).toBe("row:10");
    expect(buildCompanyDedupeKey("Filtec", "https://linktr.ee/filtec", 134)).toBe("row:134");
  });
});
