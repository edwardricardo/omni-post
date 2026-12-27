/**
 * @file MentionParser.ts
 * @description Pure domain service for parsing @mention markup in text content.
 *   Mention format: @[DisplayName](customerUserId)
 *   No external dependencies -- all functions are pure and stateless.
 * @layer domain
 */

/**
 * Represents a single parsed mention extracted from text content.
 */
export interface ParsedMention {
  readonly displayName: string;
  readonly customerUserId: string;
  /** The full raw match string, e.g. "@[Alice](uuid-123)" */
  readonly raw: string;
}

/**
 * Regex pattern matching the @[DisplayName](customerUserId) format.
 * Captures: group 1 = display name, group 2 = customer user ID
 */
const MENTION_PATTERN = /@\[([^\]]+)\]\(([^)]+)\)/g;

/**
 * @class MentionParser
 * @description Stateless domain service that extracts mention markup
 *   (`@[DisplayName](customerUserId)`) from text content. All methods are static pure
 *   functions.
 */
export class MentionParser {
  /**
   * @method parse
   * @description Extracts all mentions from the given text.
   * @param text - The text content potentially containing mentions
   * @returns Array of ParsedMention objects found in the text
   */
  static parse(text: string): ParsedMention[] {
    const mentions: ParsedMention[] = [];
    const regex = new RegExp(MENTION_PATTERN.source, MENTION_PATTERN.flags);
    let match = regex.exec(text);

    while (match !== null) {
      const displayName = match[1];
      const customerUserId = match[2];

      if (displayName && customerUserId) {
        mentions.push({
          displayName,
          customerUserId,
          raw: match[0],
        });
      }

      match = regex.exec(text);
    }

    return mentions;
  }

  /**
   * @method extractUniqueIds
   * @description Extracts a deduplicated array of CustomerUser IDs from the text.
   * @param text - The text content containing mentions
   * @returns Array of unique CustomerUser IDs mentioned in the text
   */
  static extractUniqueIds(text: string): string[] {
    const mentions = MentionParser.parse(text);
    return [...new Set(mentions.map((m) => m.customerUserId))];
  }
}
