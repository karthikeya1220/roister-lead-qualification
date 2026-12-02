import { campaigns, leads, type Database } from "@roister/shared";
import { eq, sql } from "drizzle-orm";

/**
 * Reconciles all campaign funnel counters directly from the leads table using a single
 * indexed aggregation query. Guarantees 100% consistency across retries and crash recovery.
 */
export async function syncCampaignCounters(
  db: Database,
  campaignId: string,
  parseErrorsCountOverride?: number
): Promise<void> {
  const [agg] = await db
    .select({
      leadRows: sql<number>`count(*)::int`,
      droppedBlank: sql<number>`count(*) filter (where ${leads.preprocessingStatus} = 'dropped_blank')::int`,
      droppedMalformed: sql<number>`count(*) filter (where ${leads.preprocessingStatus} = 'dropped_malformed')::int`,
      droppedDuplicate: sql<number>`count(*) filter (where ${leads.preprocessingStatus} = 'dropped_duplicate')::int`,
      remainingAfterCleaning: sql<number>`count(*) filter (where ${leads.preprocessingStatus} = 'passed')::int`,
      companyFit: sql<number>`count(*) filter (where ${leads.preprocessingStatus} = 'passed' and ${leads.companyFit} = 'fit')::int`,
      companyNoFit: sql<number>`count(*) filter (where ${leads.preprocessingStatus} = 'passed' and ${leads.companyFit} = 'no_fit')::int`,
      companyError: sql<number>`count(*) filter (where ${leads.preprocessingStatus} = 'passed' and ${leads.companyFit} = 'error')::int`,
      titleFit: sql<number>`count(*) filter (where ${leads.companyFit} = 'fit' and ${leads.titleFit} = 'fit')::int`,
      titleNoFit: sql<number>`count(*) filter (where ${leads.companyFit} = 'fit' and ${leads.titleFit} = 'no_fit')::int`,
      titleError: sql<number>`count(*) filter (where ${leads.companyFit} = 'fit' and ${leads.titleFit} = 'error')::int`,
      droppedPersonalEmail: sql<number>`count(*) filter (where ${leads.titleFit} = 'fit' and ${leads.personalEmailStatus} = 'dropped')::int`,
      droppedDomainMismatch: sql<number>`count(*) filter (where ${leads.titleFit} = 'fit' and ${leads.personalEmailStatus} = 'passed' and ${leads.domainCheckStatus} = 'mismatch')::int`,
      domainReviewCount: sql<number>`count(*) filter (where ${leads.titleFit} = 'fit' and ${leads.personalEmailStatus} = 'passed' and ${leads.domainCheckStatus} = 'review')::int`,
      cleaningFailedCount: sql<number>`count(*) filter (where ${leads.titleFit} = 'fit' and ${leads.personalEmailStatus} = 'passed' and ${leads.domainCheckStatus} = 'match' and ${leads.cleaningStatus} = 'failed')::int`,
      finalQualifiedCount: sql<number>`count(*) filter (where ${leads.isQualified} = true)::int`,
    })
    .from(leads)
    .where(eq(leads.campaignId, campaignId));

  if (!agg) return;

  const [existing] = await db
    .select({ parseErrorsCount: campaigns.parseErrorsCount })
    .from(campaigns)
    .where(eq(campaigns.id, campaignId));

  const parseErrors = parseErrorsCountOverride ?? existing?.parseErrorsCount ?? 0;

  await db
    .update(campaigns)
    .set({
      totalImported: agg.leadRows + parseErrors,
      parseErrorsCount: parseErrors,
      droppedBlankEmail: agg.droppedBlank,
      droppedMalformedEmail: agg.droppedMalformed,
      droppedDuplicateEmail: agg.droppedDuplicate,
      remainingAfterCleaning: agg.remainingAfterCleaning,
      companyFitCount: agg.companyFit,
      companyNoFitCount: agg.companyNoFit,
      companyErrorCount: agg.companyError,
      titleFitCount: agg.titleFit,
      titleNoFitCount: agg.titleNoFit,
      titleErrorCount: agg.titleError,
      droppedPersonalEmail: agg.droppedPersonalEmail,
      droppedDomainMismatch: agg.droppedDomainMismatch,
      domainReviewCount: agg.domainReviewCount,
      cleaningFailedCount: agg.cleaningFailedCount,
      finalQualifiedCount: agg.finalQualifiedCount,
      updatedAt: new Date(),
    })
    .where(eq(campaigns.id, campaignId));
}
