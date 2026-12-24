/**
 * @file constants.ts
 * @description Predefined TTL values (CacheTTL), in seconds, for common caching patterns used
 *              across the platform.
 * @layer infrastructure
 */

// Cache TTL constants
export const CacheTTL = {
  SHORT: 300, // 5 minutes
  MEDIUM: 1800, // 30 minutes
  LONG: 3600, // 1 hour
  WEEK: 604800, // 7 days
};
