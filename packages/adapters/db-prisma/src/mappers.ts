/**
 * @file mappers.ts
 * @description Bidirectional enum mappers between Prisma DB representations and domain types
 *              for Provider, ThreadStrategy and TweetStatus.
 * @layer infrastructure
 */

// Database type definitions
export type Provider =
  | "X"
  | "INSTAGRAM"
  | "FACEBOOK"
  | "YOUTUBE"
  | "TIKTOK"
  | "SNAPCHAT"
  | "TELEGRAM"
  | "PINTEREST"
  | "LINKEDIN"
  | "BLUESKY"
  | "THREADS";

type AppProvider =
  | "x"
  | "instagram"
  | "facebook"
  | "youtube"
  | "tiktok"
  | "snapchat"
  | "telegram"
  | "pinterest"
  | "linkedin"
  | "bluesky"
  | "threads";

/**
 * @description Maps the database Provider enum to the application provider string.
 * @param provider - The stored provider.
 * @returns The provider in lower case.
 */
export function mapProviderFromDB(provider: Provider): AppProvider {
  return provider.toLowerCase() as AppProvider;
}

/**
 * @description Maps the application provider string to the database Provider enum.
 * @param provider - The application provider.
 * @returns The provider in upper case.
 */
export function mapProviderToDB(provider: AppProvider): Provider {
  return provider.toUpperCase() as Provider;
}

/**
 * @description Maps the stored thread strategy to the application type; the values are shared.
 * @param strategy - The stored strategy.
 * @returns The same strategy.
 */
export function mapThreadStrategyFromDB<T extends string>(strategy: T): T {
  return strategy;
}

/**
 * @description Maps the application thread strategy to the stored type; the values are shared.
 * @param strategy - The application strategy.
 * @returns The same strategy.
 */
export function mapThreadStrategyToDB<T extends string>(strategy: T): T {
  return strategy;
}

/**
 * @description Maps the stored tweet status to the application type; the values are shared.
 * @param status - The stored status.
 * @returns The same status.
 */
export function mapTweetStatusFromDB<T extends string>(status: T): T {
  return status;
}

/**
 * @description Maps the application tweet status to the stored type; the values are shared.
 * @param status - The application status.
 * @returns The same status.
 */
export function mapTweetStatusToDB<T extends string>(status: T): T {
  return status;
}
