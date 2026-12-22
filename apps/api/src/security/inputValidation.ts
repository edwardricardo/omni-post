/**
 * @file inputValidation.ts
 * @description Security-focused input validation with SQL injection and XSS pattern detection,
 *              and reusable Zod schemas for common fields (email, name, content).
 * @layer infrastructure
 */
import { z, ZodSchema } from "zod";

// Security validation rules
export class SecurityValidator {
  private static readonly SQL_INJECTION_PATTERNS = [
    /(\b(SELECT|INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|EXEC|UNION|SCRIPT)\b)/i,
    /(-{2}|\/\*|\*\/)/,
    /(\b(OR|AND)\s+\d+\s*=\s*\d+)/i,
    /(['";])/,
    /(\bxp_\w+)/i,
    /(DROP\s+TABLE)/i,
    /(;\s*DROP)/i,
    /('\s*;\s*DROP)/i,
    /('\s*OR\s*'\w*'\s*=\s*'\w*)/i,
  ];

  private static readonly XSS_PATTERNS = [
    /<script[^>]*>.*?<\/script>/gi,
    /<script[^>]*>/gi,
    /<\/script>/gi,
    /<iframe[^>]*>.*?<\/iframe>/gi,
    /<object[^>]*>.*?<\/object>/gi,
    /<embed[^>]*>/gi,
    /<link[^>]*>/gi,
    /javascript:/gi,
    /vbscript:/gi,
    /onload\s*=/gi,
    /onclick\s*=/gi,
    /onerror\s*=/gi,
    /onmouseover\s*=/gi,
    /onfocus\s*=/gi,
    /onblur\s*=/gi,
    /alert\s*\(/gi,
    /<.*on\w+\s*=/gi,
  ];

  private static readonly PATH_TRAVERSAL_PATTERNS = [
    /\.\./,
    /\/\.\.\//,
    /\\\.\.\\/,
    /%2e%2e/i,
    /%252e%252e/i,
    /\.\.%2f/i,
    /\.\.%5c/i,
    /\.\.\/etc\/passwd/i,
    /\.\.\\etc\\passwd/i,
    /\.\.\/.*/,
  ];

  private static readonly COMMAND_INJECTION_PATTERNS = [
    /[;&|`$(){}[\]]/,
    /\b(cat|ls|pwd|whoami|id|uname|ps|netstat|ifconfig|wget|curl|nc|ncat|telnet|ssh|scp|rsync)\b/i,
    /(>|>>|<|\||&)/,
    /(\$\(|`)/,
    /(;\s*ls\s)/i,
    /(test;\s*ls)/i,
    /(ls\s*-la)/i,
  ];

  /**
   * @method validateString
   * @description Tests a string against the SQL injection, XSS, path traversal and command injection pattern lists and
   *              reports a threat label for each list that matches. It also reports EXCESSIVE_LENGTH when the string is
   *              longer than the limit of its context (email 320, name 256, title 512, body 10000, url 2048, uuid 36,
   *              channelId 100, any other context 1000), NULL_BYTE when it contains a null character and
   *              CONTROL_CHARACTERS when it contains a character of U+0000-U+001F or U+007F-U+009F, a check skipped
   *              for a context whose name contains "body". The pattern lists are broad: for example any quote,
   *              semicolon, ampersand, pipe, backtick, angle bracket, dollar sign, bracket, brace or parenthesis
   *              matches, as do tab and newline characters.
   * @param value - String to inspect
   * @param context - Field kind that selects the length limit and the control-character rule
   * @returns isValid, true when no threat was found, and the threat labels found, in check order
   */
  static validateString(value: string, context: string): { isValid: boolean; threats: string[] } {
    const threats: string[] = [];

    // SQL Injection check
    if (this.SQL_INJECTION_PATTERNS.some((pattern) => pattern.test(value))) {
      threats.push("SQL_INJECTION");
    }

    // XSS check
    if (this.XSS_PATTERNS.some((pattern) => pattern.test(value))) {
      threats.push("XSS");
    }

    // Path traversal check
    if (this.PATH_TRAVERSAL_PATTERNS.some((pattern) => pattern.test(value))) {
      threats.push("PATH_TRAVERSAL");
    }

    // Command injection check
    if (this.COMMAND_INJECTION_PATTERNS.some((pattern) => pattern.test(value))) {
      threats.push("COMMAND_INJECTION");
    }

    // Length validation based on context
    const maxLengths: Record<string, number> = {
      email: 320,
      name: 256,
      title: 512,
      body: 10000,
      url: 2048,
      uuid: 36,
      channelId: 100,
      default: 1000,
    };

    const maxLength = maxLengths[context] || maxLengths.default;
    if (maxLength && value.length > maxLength) {
      threats.push("EXCESSIVE_LENGTH");
    }

    // Null byte check
    if (value.includes("\0")) {
      threats.push("NULL_BYTE");
    }

    // Detect control chars as a security threat — the regex intentionally
    // matches the control-char range, so no-control-regex is expected here.
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f-\u009f]/.test(value) && !context.includes("body")) {
      threats.push("CONTROL_CHARACTERS");
    }

    return { isValid: threats.length === 0, threats };
  }

  /**
   * @method sanitizeString
   * @description Removes the control characters of U+0000-U+001F and U+007F-U+009F, including null bytes, then trims
   *              surrounding whitespace. It does not remove SQL, script or path content.
   * @param value - String to clean
   * @returns The cleaned string
   */
  static sanitizeString(value: string): string {
    return (
      value
        // Strip control chars — regex intentionally matches control range.
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, "") // Remove control characters
        .replace(/\0/g, "") // Remove null bytes
        .trim()
    );
  }
}

/**
 * @description Wraps a Zod schema with a deep check: after the base schema, every string found in the parsed value,
 *   at any depth of objects and arrays, goes through SecurityValidator.validateString and each threat found becomes
 *   an issue "Security threat detected: <label>" at the path of the string. The context of a string is the last key
 *   of its path (an array index for an array element), or "default" at the root, so only fields named like a known
 *   context get that context's length limit.
 * @param baseSchema - Schema to wrap
 * @returns The schema with the added refinement
 */
export const createSecureSchema = <T>(baseSchema: ZodSchema<T>) => {
  return baseSchema.superRefine((data: unknown, ctx) => {
    const validateRecursively = (obj: unknown, path: string[] = []) => {
      if (typeof obj === "string") {
        const contextKey = path[path.length - 1] || "default";
        const validation = SecurityValidator.validateString(obj, contextKey);

        if (!validation.isValid) {
          validation.threats.forEach((threat) => {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Security threat detected: ${threat}`,
              path: path,
            });
          });
        }
      } else if (Array.isArray(obj)) {
        obj.forEach((item, index) => {
          validateRecursively(item, [...path, index.toString()]);
        });
      } else if (obj && typeof obj === "object") {
        Object.entries(obj).forEach(([key, value]) => {
          validateRecursively(value, [...path, key]);
        });
      }
    };

    validateRecursively(data);
  });
};

// Enhanced validation schemas
export const SecureSchemas = {
  // User input with stricter validation
  userEmail: z
    .string()
    .email()
    .max(320)
    .superRefine((email, ctx) => {
      const validation = SecurityValidator.validateString(email, "email");
      if (!validation.isValid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Security threat detected in email: ${validation.threats.join(", ")}`,
        });
      }
    }),

  userName: z
    .string()
    .min(1)
    .max(256)
    .superRefine((name, ctx) => {
      const validation = SecurityValidator.validateString(name, "name");
      if (!validation.isValid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Security threat detected in name: ${validation.threats.join(", ")}`,
        });
      }
    }),

  postBody: z
    .string()
    .min(1)
    .max(10000)
    .superRefine((body, ctx) => {
      const validation = SecurityValidator.validateString(body, "body");
      if (!validation.isValid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Security threat detected in content: ${validation.threats.join(", ")}`,
        });
      }
    }),

  url: z
    .string()
    .url()
    .max(2048)
    .transform((url, ctx) => {
      // Additional URL validation
      try {
        const parsed = new URL(url);
        const allowedProtocols = ["http:", "https:"];
        if (!allowedProtocols.includes(parsed.protocol)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Invalid URL or unsupported protocol",
          });
          return z.NEVER;
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Invalid URL format",
        });
        return z.NEVER;
      }
      return url;
    }),

  // File path validation
  filePath: z
    .string()
    .max(255)
    .superRefine((path, ctx) => {
      const validation = SecurityValidator.validateString(path, "filePath");
      if (!validation.isValid || path.includes("..")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid file path or security threat detected: ${validation.threats.join(", ")}`,
        });
      }
    }),

  // Channel ID validation
  channelId: z
    .string()
    .min(1)
    .max(100)
    .superRefine((channelId, ctx) => {
      const validation = SecurityValidator.validateString(channelId, "channelId");
      if (!validation.isValid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid channel ID or security threat detected: ${validation.threats.join(", ")}`,
        });
      }
    }),
};
