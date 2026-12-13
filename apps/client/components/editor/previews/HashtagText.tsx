/**
 * @file HashtagText.tsx
 * @description Splits a string into spans, highlighting `#hashtag` runs with
 *              a configurable className. Shared by every preview that highlights
 *              hashtags, so they read the same in each.
 * @component HashtagText
 * @layer infrastructure
 */

interface HashtagTextProps {
  text: string;
  /** Tailwind class applied to each `#tag` span. */
  hashtagClassName: string;
}

/**
 * Renders `text` with `#hashtag` runs wrapped in a span carrying
 * `hashtagClassName`. Plain text falls through unchanged.
 */
export function HashtagText({ text, hashtagClassName }: HashtagTextProps) {
  const parts = text.split(/(#\w+)/g);
  return (
    <>
      {parts.map((part, index) =>
        /^#\w+/.test(part) ? (
          <span key={index} className={hashtagClassName}>
            {part}
          </span>
        ) : (
          <span key={index}>{part}</span>
        )
      )}
    </>
  );
}
