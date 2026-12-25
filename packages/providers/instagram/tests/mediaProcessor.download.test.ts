/**
 * @file mediaProcessor.download.test.ts
 * @description How InstagramMediaProcessor gets the video ffprobe and ffmpeg read: they open a
 *   downloaded file and nothing else, an address inside the network is refused before either
 *   starts, and no file stays on the disk. The two programs are doubles; the files are real.
 * @layer infrastructure
 */
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchBeside,
  startInternalServer,
  type InternalServer,
} from "@providers/shared/test-utils/internalServer.js";

type ExecFileCallback = (error: Error | null, result: { stdout: string; stderr: string }) => void;

const { execFile } = vi.hoisted(() => ({
  execFile:
    vi.fn<
      (
        program: string,
        args: string[],
        options: { timeout: number },
        done: ExecFileCallback
      ) => void
    >(),
}));

vi.mock("node:child_process", () => ({ execFile }));
vi.mock("@adapters/external-apis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@adapters/external-apis")>()),
  createExternalApiCircuitBreaker: () => ({
    call: async <T>(_service: string, _operation: string, work: () => Promise<T>) => work(),
  }),
}));
vi.mock("@adapters/storage-s3", () => ({
  createS3StorageAdapter: () => ({
    generateUploadSignature: async () => ({
      ok: true,
      value: { url: "https://storage.example.com/", fields: { key: "reel" } },
    }),
  }),
}));

import { COMMON_ERRORS, HTTP_ERRORS } from "@shared/types";
import { InstagramMediaProcessor } from "../src/mediaProcessor.js";

const VIDEO_URL = "https://media.example.com/clip.mp4";

/** What ffprobe prints of a landscape video, which a Reel needs re-encoded. */
const LANDSCAPE = JSON.stringify({
  streams: [{ codec_type: "video", width: 1920, height: 1080, r_frame_rate: "30/1" }],
  format: { duration: "30", bit_rate: "2500000", format_name: "mp4" },
});

describe("InstagramMediaProcessor, the video its programs read", () => {
  let server: InternalServer;
  /** The directory this machine's temporary files go to while a case runs. */
  let temporary: string;
  /** Each program that started, with its arguments and the bytes of the file it was given. */
  let started: { program: string; args: string[]; input: string }[];
  /** The program that fails, if any. */
  let failing: string | null;
  let mediaAnswer: () => Response;
  const processor = new InstagramMediaProcessor("https://storage.example.com");

  /** The file a program opens: ffmpeg takes it after `-i`, ffprobe last. */
  function inputOf(program: string, args: string[]): string {
    return (program === "ffmpeg" ? args[args.indexOf("-i") + 1] : args.at(-1)) ?? "";
  }

  beforeAll(async () => {
    server = await startInternalServer();
  });

  beforeEach(async () => {
    server.received.length = 0;
    started = [];
    failing = null;
    mediaAnswer = () => new Response("video bytes");
    temporary = await mkdtemp(path.join(tmpdir(), "media-processor-test-"));
    vi.stubEnv("TMPDIR", temporary);
    vi.stubEnv("AWS_REGION", "us-east-1");
    vi.stubEnv("AWS_S3_BUCKET", "fixture-bucket");
    vi.stubGlobal(
      "fetch",
      fetchBeside(server, globalThis.fetch, (request) =>
        request.url === VIDEO_URL ? mediaAnswer() : new Response(null, { status: 204 })
      )
    );
    execFile.mockImplementation((program, args, _options, done) => {
      const input = inputOf(program, args);
      const run = async (): Promise<string> => {
        const bytes = existsSync(input) ? await readFile(input, "utf8") : "";
        started.push({ program, args, input: bytes });
        if (program === failing) throw new Error(`${program} failed`);
        if (program === "ffmpeg") await writeFile(args.at(-1) ?? "", "encoded");
        return program === "ffprobe" ? LANDSCAPE : "";
      };
      run().then(
        (stdout) => done(null, { stdout, stderr: "" }),
        (error: Error) => done(error, { stdout: "", stderr: "" })
      );
    });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(temporary, { recursive: true, force: true });
  });

  afterAll(async () => {
    await server.close();
  });

  it("gives ffprobe and ffmpeg the downloaded file, and the address to neither", async () => {
    await processor.optimizeForReels(VIDEO_URL);

    expect(started.map(({ program, input }) => [program, input])).toEqual([
      ["ffprobe", "video bytes"],
      ["ffmpeg", "video bytes"],
    ]);
    expect(started.flatMap(({ args }) => args).join(" ")).not.toContain("media.example.com");
  });

  it.each([
    ["every protocol but file", "-protocol_whitelist", "file"],
    ["every container but MP4 and QuickTime", "-format_whitelist", "mov"],
  ])("closes both programs to %s, ahead of the input it governs", async (_what, name, value) => {
    await processor.optimizeForReels(VIDEO_URL);

    const options = started.map(({ program, args }) => {
      const option = args.indexOf(name);
      return [args[option + 1], option >= 0 && option < args.indexOf(inputOf(program, args))];
    });
    expect(options).toEqual([
      [value, true],
      [value, true],
    ]);
  });

  it("bounds both programs in time", async () => {
    await processor.optimizeForReels(VIDEO_URL);

    expect(execFile.mock.calls.map(([program, , options]) => [program, options])).toEqual([
      ["ffprobe", { timeout: 30_000 }],
      ["ffmpeg", { timeout: 180_000 }],
    ]);
  });

  it("leaves no file on the disk when it succeeds", async () => {
    await processor.validateVideo(VIDEO_URL, "REELS");
    await processor.optimizeForReels(VIDEO_URL);

    expect(started).toHaveLength(3);
    expect(await readdir(temporary)).toEqual([]);
  });

  it.each(["ffprobe", "ffmpeg"])("leaves no file on the disk when %s fails", async (program) => {
    failing = program;

    await expect(processor.optimizeForReels(VIDEO_URL)).rejects.toThrow(`${program} failed`);

    expect(await readdir(temporary)).toEqual([]);
  });

  it("leaves no file on the disk when the download breaks in the middle", async () => {
    mediaAnswer = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("half"));
          },
          pull(controller) {
            controller.error(new Error("connection lost"));
          },
        })
      );

    await expect(processor.getVideoMetadata(VIDEO_URL)).rejects.toThrow("connection lost");

    expect(started).toEqual([]);
    expect(await readdir(temporary)).toEqual([]);
  });

  it("starts no program when the server does not give the video", async () => {
    mediaAnswer = () => new Response("not found", { status: 404 });

    await expect(processor.getVideoMetadata(VIDEO_URL)).rejects.toMatchObject({
      code: COMMON_ERRORS.TRANSIENT_FAILURE.code,
    });

    expect(started).toEqual([]);
    expect(await readdir(temporary)).toEqual([]);
  });

  it.each(["getVideoMetadata", "optimizeForReels"] as const)(
    "refuses an address inside the network in %s before a program starts",
    async (method) => {
      await expect(processor[method](`${server.url}/clip.mp4`)).rejects.toMatchObject({
        code: HTTP_ERRORS.EGRESS_DESTINATION_REFUSED.code,
      });

      expect(server.received).toEqual([]);
      expect(started).toEqual([]);
      expect(await readdir(temporary)).toEqual([]);
    }
  );
});
