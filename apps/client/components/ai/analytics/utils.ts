/**
 * @file utils.ts
 * @description Pure formatting helpers shared across predictive analytics components:
 * number formatting (K/M).
 * @layer infrastructure
 */

/**
 * @description Formats a number with a K or M suffix from a thousand and a million upwards.
 * @param num - The number to format
 * @param decimals - The digits after the decimal point; none by default
 * @returns The formatted number
 */
export const formatNumber = (num: number, decimals = 0): string => {
  if (num >= 1000000) return `${(num / 1000000).toFixed(decimals)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(decimals)}K`;
  return num.toFixed(decimals);
};
