/**
 * @file AnalyticsQueryRepository.ts
 * @description Repository port for analytics queries, which declares no member, and the date range
 *   filter its adapter reads.
 * @layer domain
 */

/**
 * Date range filter for analytics queries
 */
export interface DateRange {
  start: Date;
  end: Date;
}

/**
 * Analytics Query Repository Interface
 *
 * This is a PORT in the hexagonal architecture - it defines what the domain
 * needs from analytics persistence without specifying how it's implemented.
 */
export interface AnalyticsQueryRepository {}
