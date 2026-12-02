import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const campaigns = pgTable("campaigns", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  status: text("status").notNull().default("importing"), // importing | queued | processing | paused | completed | failed
  currentStage: text("current_stage").notNull().default("import"), // import | clean | company_fit | title_fit | finalize
  pauseRequested: boolean("pause_requested").notNull().default(false),

  csvFilename: text("csv_filename"),
  icpFilename: text("icp_filename"),
  csvHeaders: jsonb("csv_headers").$type<string[]>().notNull().default([]),
  icpExtractedText: text("icp_extracted_text"),
  companyFitPrompt: text("company_fit_prompt"),
  titleFitPrompt: text("title_fit_prompt"),

  // Worker lease fields for crash recovery
  workerId: text("worker_id"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),

  // Funnel counters (all lead counts, reconciled via SQL)
  totalImported: integer("total_imported").notNull().default(0),
  parseErrorsCount: integer("parse_errors_count").notNull().default(0),
  droppedBlankEmail: integer("dropped_blank_email").notNull().default(0),
  droppedMalformedEmail: integer("dropped_malformed_email").notNull().default(0),
  droppedDuplicateEmail: integer("dropped_duplicate_email").notNull().default(0),
  remainingAfterCleaning: integer("remaining_after_cleaning").notNull().default(0),

  companyFitCount: integer("company_fit_count").notNull().default(0),
  companyNoFitCount: integer("company_no_fit_count").notNull().default(0),
  companyErrorCount: integer("company_error_count").notNull().default(0),

  titleFitCount: integer("title_fit_count").notNull().default(0),
  titleNoFitCount: integer("title_no_fit_count").notNull().default(0),
  titleErrorCount: integer("title_error_count").notNull().default(0),

  droppedPersonalEmail: integer("dropped_personal_email").notNull().default(0),
  droppedDomainMismatch: integer("dropped_domain_mismatch").notNull().default(0),
  domainReviewCount: integer("domain_review_count").notNull().default(0),
  cleaningFailedCount: integer("cleaning_failed_count").notNull().default(0),
  finalQualifiedCount: integer("final_qualified_count").notNull().default(0),

  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
});

export const campaignCompanies = pgTable(
  "campaign_companies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    companyKey: text("company_key").notNull(),
    rawCompanyName: text("raw_company_name"),
    cleanedCompanyName: text("cleaned_company_name"),
    website: text("website"),
    registrableDomain: text("registrable_domain"),
    industry: text("industry"),
    employeeCount: text("employee_count"),
    companySize: text("company_size"),
    country: text("country"),
    description: text("description"),
    extraData: jsonb("extra_data").$type<Record<string, string>>(),

    companyFit: text("company_fit").notNull().default("pending"), // pending | fit | no_fit | error
    companyFitReason: text("company_fit_reason"),
    scoredAt: timestamp("scored_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("campaign_companies_campaign_key_uidx").on(table.campaignId, table.companyKey),
    index("campaign_companies_fit_idx").on(table.campaignId, table.companyFit),
  ]
);

export const leads = pgTable(
  "leads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    companyId: uuid("company_id").references(() => campaignCompanies.id, {
      onDelete: "set null",
    }),
    rowNumber: integer("row_number").notNull(),

    rawEmail: text("raw_email"),
    normalizedEmail: text("normalized_email"),

    rawFirstName: text("raw_first_name"),
    cleanedFirstName: text("cleaned_first_name"),
    rawLastName: text("raw_last_name"),
    cleanedLastName: text("cleaned_last_name"),
    cleanedFullName: text("cleaned_full_name"),

    title: text("title"),
    rawCompanyName: text("raw_company_name"),
    cleanedCompanyName: text("cleaned_company_name"),
    companyWebsite: text("company_website"),

    rawData: jsonb("raw_data").$type<Record<string, string>>().notNull().default({}),

    preprocessingStatus: text("preprocessing_status").notNull(), // passed | dropped_blank | dropped_malformed | dropped_duplicate | parse_error
    companyFit: text("company_fit").notNull().default("pending"), // pending | fit | no_fit | error | skipped
    titleFit: text("title_fit").notNull().default("pending"), // pending | fit | no_fit | error | skipped

    personalEmailStatus: text("personal_email_status").notNull().default("pending"), // pending | passed | dropped | skipped
    domainCheckStatus: text("domain_check_status").notNull().default("pending"), // pending | match | mismatch | review | skipped
    cleaningStatus: text("cleaning_status").notNull().default("pending"), // pending | passed | failed | skipped

    isQualified: boolean("is_qualified").notNull().default(false),
  },
  (table) => [
    index("leads_campaign_row_idx").on(table.campaignId, table.rowNumber),
    index("leads_campaign_company_idx").on(table.campaignId, table.companyId),
    index("leads_campaign_preproc_idx").on(table.campaignId, table.preprocessingStatus),
    index("leads_campaign_fit_idx").on(table.campaignId, table.companyFit, table.titleFit),
    index("leads_campaign_qualified_idx")
      .on(table.campaignId, table.rowNumber)
      .where(sql`${table.isQualified} = true`),
  ]
);

export const campaignErrors = pgTable(
  "campaign_errors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    rowNumber: integer("row_number"),
    stage: text("stage").notNull(), // import | company_fit | title_fit | finalize
    entityId: uuid("entity_id"),
    rawSnippet: text("raw_snippet"),
    errorMessage: text("error_message").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("campaign_errors_campaign_stage_idx").on(table.campaignId, table.stage)]
);

export type Campaign = typeof campaigns.$inferSelect;
export type NewCampaign = typeof campaigns.$inferInsert;
export type CampaignCompany = typeof campaignCompanies.$inferSelect;
export type Lead = typeof leads.$inferSelect;
export type CampaignError = typeof campaignErrors.$inferSelect;
