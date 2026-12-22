/**
 * @file value-objects.media-provider.test.ts
 * @description Tests for Domain Value Objects - MediaAttachment, ScheduledTime and Provider
 * @layer infrastructure
 */
import { describe, it, expect } from "vitest";
import { MediaAttachment, MediaId, ScheduledTime, Provider } from "./value-objects.fixtures.js";

/** A Provider of the given type, for fixtures. */
const providerOf = (type: string): Provider => {
  const parsed = Provider.fromString(type);
  if (!parsed.ok) throw parsed.error;
  return parsed.value;
};

describe("Domain Value Objects - MediaAttachment", () => {
  it("should create image attachment", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "https://example.com/image.jpg",
      width: 1200,
      height: 800,
      altText: "A test image",
    });
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.isImage()).toBeTruthy();
      expect(result.value.width).toBe(1200);
      expect(result.value.altText).toBe("A test image");
    }
  });

  it("should create video attachment", () => {
    const result = MediaAttachment.create({
      type: "video",
      url: "https://example.com/video.mp4",
      durationMs: 30000,
    });
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.isVideo()).toBeTruthy();
      expect(result.value.durationMs).toBe(30000);
    }
  });

  it("should reject invalid URL", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "not-a-url",
    });
    expect(result.ok).toBeFalsy();
  });

  it("should reject empty URL", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "",
    });
    expect(result.ok).toBeFalsy();
  });

  it("should reject invalid media type", () => {
    const result = MediaAttachment.create({
      type: "audio" as "image",
      url: "https://example.com/audio.mp3",
    });
    expect(result.ok).toBeFalsy();
  });

  it("should reject width of 0", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "https://example.com/img.jpg",
      width: 0,
    });
    expect(result.ok).toBeFalsy();
  });

  it("should reject negative width", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "https://example.com/img.jpg",
      width: -1,
    });
    expect(result.ok).toBeFalsy();
  });

  it("should reject height of 0", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "https://example.com/img.jpg",
      height: 0,
    });
    expect(result.ok).toBeFalsy();
  });

  it("should reject durationMs of 0 for video", () => {
    const result = MediaAttachment.create({
      type: "video",
      url: "https://example.com/vid.mp4",
      durationMs: 0,
    });
    expect(result.ok).toBeFalsy();
  });

  it("should reject negative durationMs", () => {
    const result = MediaAttachment.create({
      type: "video",
      url: "https://example.com/vid.mp4",
      durationMs: -1,
    });
    expect(result.ok).toBeFalsy();
  });

  it("should reject fileSizeBytes of 0", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "https://example.com/img.jpg",
      fileSizeBytes: 0,
    });
    expect(result.ok).toBeFalsy();
  });

  it("isGif() should return true for gif type", () => {
    const result = MediaAttachment.create({
      type: "gif",
      url: "https://example.com/anim.gif",
    });
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.isGif()).toBe(true);
    }
  });

  it("isGif() should return false for image type", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "https://example.com/img.jpg",
    });
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.isGif()).toBe(false);
    }
  });

  it("isVideo() should return false for image type", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "https://example.com/img.jpg",
    });
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.isVideo()).toBe(false);
    }
  });

  it("isImage() should return false for video type", () => {
    const result = MediaAttachment.create({
      type: "video",
      url: "https://example.com/vid.mp4",
    });
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.isImage()).toBe(false);
    }
  });

  it("should create media with custom MediaId (preserved)", () => {
    const customId = MediaId.generate();
    const result = MediaAttachment.create({
      type: "image",
      url: "https://example.com/img.jpg",
      id: customId,
    });
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.id.equals(customId)).toBeTruthy();
    }
  });

  it("withAltText should return a new immutable instance", () => {
    const result = MediaAttachment.create({
      type: "image",
      url: "https://example.com/img.jpg",
      altText: "Original alt",
    });
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      const original = result.value;
      const updated = original.withAltText("New alt");
      expect(original.altText).toBe("Original alt");
      expect(updated.altText).toBe("New alt");
      expect(original.equals(original)).toBeTruthy();
      expect(original.equals(updated)).toBeTruthy();
    }
  });
});

describe("Domain Value Objects - ScheduledTime", () => {
  it("should create valid scheduled time", () => {
    const futureDate = new Date(Date.now() + 30 * 60 * 1000);
    const result = ScheduledTime.create({ dateTime: futureDate });
    expect(result.ok).toBeTruthy();
  });

  it("should reject past date", () => {
    const pastDate = new Date(Date.now() - 1000);
    const result = ScheduledTime.create({ dateTime: pastDate });
    expect(result.ok).toBeFalsy();
  });

  it("should reject date less than 5 minutes in future", () => {
    const tooSoon = new Date(Date.now() + 2 * 60 * 1000);
    const result = ScheduledTime.create({ dateTime: tooSoon });
    expect(result.ok).toBeFalsy();
  });

  it("should reject date more than 1 year in future", () => {
    const tooFar = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000);
    const result = ScheduledTime.create({ dateTime: tooFar });
    expect(result.ok).toBeFalsy();
  });

  it("reconstitute should bypass future validation (for past DB times)", () => {
    const pastDate = new Date(Date.now() - 60 * 60 * 1000);
    const scheduled = ScheduledTime.reconstitute(pastDate, "UTC");
    expect(scheduled.timezone).toBe("UTC");
  });
});

describe("Domain Value Objects - Provider", () => {
  it("should create provider from string", () => {
    const result = Provider.fromString("X");
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.isX()).toBeTruthy();
      expect(result.value.displayName).toBe("X (Twitter)");
    }
  });

  it("should accept lowercase provider string", () => {
    const result = Provider.fromString("instagram");
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.isInstagram()).toBeTruthy();
    }
  });

  it("should reject invalid provider", () => {
    const result = Provider.fromString("invalid");
    expect(result.ok).toBeFalsy();
  });

  it("creates a Threads provider from string with correct capabilities", () => {
    const result = Provider.fromString("threads");
    expect(result.ok).toBeTruthy();
    if (result.ok) {
      expect(result.value.isThreads()).toBeTruthy();
      expect(result.value.displayName).toBe("Threads");
      expect(result.value.supportsCarousel()).toBeTruthy();
      expect(result.value.supportsThreads()).toBeTruthy();
      expect(result.value.maxCharacters).toBe(500);
    }
  });

  it("should have complete capability matrix for X", () => {
    const x = providerOf("X");
    expect(x.supportsImages()).toBeTruthy();
    expect(x.supportsVideos()).toBeTruthy();
    expect(x.supportsGifs()).toBeTruthy();
    expect(x.supportsThreads()).toBeTruthy();
    expect(x.supportsMentions()).toBeTruthy();
    expect(x.supportsLinks()).toBeTruthy();
    expect(x.supportsPolls()).toBeTruthy();
    expect(x.supportsStories()).toBeFalsy();
    expect(x.supportsReels()).toBeFalsy();
    expect(x.supportsCarousel()).toBeFalsy();
    expect(x.maxCharacters).toBe(280);
    expect(x.maxVideoDurationSeconds).toBe(140);
    expect(x.displayName.length > 0).toBeTruthy();
    expect(x.icon.length > 0).toBeTruthy();
    expect(x.color.length > 0).toBeTruthy();
    expect(x.isValidContentLength(0)).toBeTruthy();
    expect(x.isValidContentLength(280)).toBeTruthy();
    expect(x.isValidContentLength(281)).toBeFalsy();
  });

  it("should have complete capability matrix for Instagram", () => {
    const ig = providerOf("INSTAGRAM");
    expect(ig.supportsImages()).toBeTruthy();
    expect(ig.supportsVideos()).toBeTruthy();
    expect(ig.supportsStories()).toBeTruthy();
    expect(ig.supportsReels()).toBeTruthy();
    expect(ig.supportsCarousel()).toBeTruthy();
    expect(ig.supportsMentions()).toBeTruthy();
    expect(ig.supportsGifs()).toBeFalsy();
    expect(ig.supportsThreads()).toBeFalsy();
    expect(ig.supportsLinks()).toBeFalsy();
    expect(ig.supportsPolls()).toBeFalsy();
    expect(ig.maxCharacters).toBe(2200);
    expect(ig.maxVideoDurationSeconds).toBe(60);
    expect(ig.displayName.length > 0).toBeTruthy();
    expect(ig.icon.length > 0).toBeTruthy();
    expect(ig.color.length > 0).toBeTruthy();
    expect(ig.isValidContentLength(2200)).toBeTruthy();
    expect(ig.isValidContentLength(2201)).toBeFalsy();
  });

  it("should have complete capability matrix for Facebook", () => {
    const fb = providerOf("FACEBOOK");
    expect(fb.supportsImages()).toBeTruthy();
    expect(fb.supportsVideos()).toBeTruthy();
    expect(fb.supportsGifs()).toBeTruthy();
    expect(fb.supportsStories()).toBeTruthy();
    expect(fb.supportsReels()).toBeTruthy();
    expect(fb.supportsCarousel()).toBeTruthy();
    expect(fb.supportsMentions()).toBeTruthy();
    expect(fb.supportsLinks()).toBeTruthy();
    expect(fb.supportsPolls()).toBeTruthy();
    expect(fb.supportsThreads()).toBeFalsy();
    expect(fb.maxCharacters).toBe(63206);
    expect(fb.maxVideoDurationSeconds).toBe(14400);
    expect(fb.displayName.length > 0).toBeTruthy();
    expect(fb.icon.length > 0).toBeTruthy();
    expect(fb.color.length > 0).toBeTruthy();
    expect(fb.isValidContentLength(63206)).toBeTruthy();
    expect(fb.isValidContentLength(63207)).toBeFalsy();
  });

  it("should have complete capability matrix for YouTube", () => {
    const yt = providerOf("YOUTUBE");
    expect(yt.supportsVideos()).toBeTruthy();
    expect(yt.supportsReels()).toBeTruthy();
    expect(yt.supportsMentions()).toBeTruthy();
    expect(yt.supportsLinks()).toBeTruthy();
    expect(yt.supportsPolls()).toBeTruthy();
    expect(yt.supportsImages()).toBeFalsy();
    expect(yt.supportsGifs()).toBeFalsy();
    expect(yt.supportsThreads()).toBeFalsy();
    expect(yt.supportsStories()).toBeFalsy();
    expect(yt.supportsCarousel()).toBeFalsy();
    expect(yt.maxCharacters).toBe(5000);
    expect(yt.maxVideoDurationSeconds).toBe(43200);
    expect(yt.displayName.length > 0).toBeTruthy();
    expect(yt.icon.length > 0).toBeTruthy();
    expect(yt.color.length > 0).toBeTruthy();
    expect(yt.isValidContentLength(5000)).toBeTruthy();
    expect(yt.isValidContentLength(5001)).toBeFalsy();
  });

  it("should have complete capability matrix for TikTok", () => {
    const tt = providerOf("TIKTOK");
    expect(tt.supportsImages()).toBeTruthy();
    expect(tt.supportsVideos()).toBeTruthy();
    expect(tt.supportsCarousel()).toBeTruthy();
    expect(tt.supportsMentions()).toBeTruthy();
    expect(tt.supportsGifs()).toBeFalsy();
    expect(tt.supportsThreads()).toBeFalsy();
    expect(tt.supportsStories()).toBeFalsy();
    expect(tt.supportsReels()).toBeFalsy();
    expect(tt.supportsLinks()).toBeFalsy();
    expect(tt.supportsPolls()).toBeFalsy();
    expect(tt.maxCharacters).toBe(2200);
    expect(tt.maxVideoDurationSeconds).toBe(600);
    expect(tt.displayName.length > 0).toBeTruthy();
    expect(tt.icon.length > 0).toBeTruthy();
    expect(tt.color.length > 0).toBeTruthy();
    expect(tt.isValidContentLength(2200)).toBeTruthy();
    expect(tt.isValidContentLength(2201)).toBeFalsy();
  });

  it("should validate content length", () => {
    const x = providerOf("X");
    expect(x.isValidContentLength(280)).toBeTruthy();
    expect(x.isValidContentLength(281)).toBeFalsy();
  });

  it("should check equality correctly", () => {
    const x1 = providerOf("X");
    const x2 = providerOf("X");
    const instagram = providerOf("INSTAGRAM");

    expect(x1.equals(x2)).toBeTruthy();
    expect(x1.equals(instagram)).toBeFalsy();
  });

  it("toString should return the provider type string", () => {
    expect(providerOf("X").toString()).toBe("X");
    expect(providerOf("INSTAGRAM").toString()).toBe("INSTAGRAM");
    expect(providerOf("FACEBOOK").toString()).toBe("FACEBOOK");
    expect(providerOf("YOUTUBE").toString()).toBe("YOUTUBE");
    expect(providerOf("TIKTOK").toString()).toBe("TIKTOK");
  });

  it("toJSON should include displayName, icon, color, capabilities", () => {
    const json = providerOf("X").toJSON();
    expect(json.type).toBe("X");
    expect(typeof json.displayName === "string").toBeTruthy();
    expect(typeof json.icon === "string").toBeTruthy();
    expect(typeof json.color === "string").toBeTruthy();
    expect(typeof json.capabilities === "object").toBeTruthy();
  });

  it("capabilities getter should return a copy (not the original reference)", () => {
    const x = providerOf("X");
    const caps1 = x.capabilities;
    const caps2 = x.capabilities;
    // Should not be the same reference
    expect(caps1 !== caps2).toBeTruthy();
    // But same values
    expect(caps1.maxCharacters).toBe(caps2.maxCharacters);
  });
});
