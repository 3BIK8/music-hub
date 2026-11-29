import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyYtDlpFailure,
  summarizeYtDlpError,
} from "../services/ytdlpErrors.js";

test("classifies yt-dlp failures in priority order", async (t) => {
  const cases = [
    {
      name: "missing executable",
      input: { spawnError: { code: "ENOENT" } },
      code: "YTDLP_NOT_FOUND",
      retryable: false,
      hint: "install yt-dlp and put it on PATH or set YTDLP_PATH",
    },
    {
      name: "timeout",
      input: { timedOut: true },
      code: "TIMEOUT",
      retryable: true,
    },
    {
      name: "unavailable video",
      input: { stderr: "ERROR: [youtube] x: Video unavailable" },
      code: "UNAVAILABLE",
      retryable: false,
    },
    {
      name: "private video",
      input: { stderr: "Private video" },
      code: "UNAVAILABLE",
      retryable: false,
    },
    {
      name: "removed by uploader",
      input: { stderr: "This video has been removed by the uploader" },
      code: "UNAVAILABLE",
      retryable: false,
    },
    {
      name: "requested format unavailable",
      input: {
        stderr:
          "ERROR: [youtube] x: Requested format is not available, use --list-formats",
      },
      code: "EXTRACTION_FAILED",
      retryable: true,
      hint: "run `yt-dlp -U`; if it persists install a JS runtime such as Deno (winget install DenoLand.Deno)",
    },
    {
      name: "warning says unavailable but error is 403",
      input: {
        stderr:
          "WARNING: [youtube] x: The following content is not available on this app\nERROR: unable to download video data: HTTP Error 403: Forbidden",
      },
      code: "EXTRACTION_FAILED",
      retryable: true,
      hint: "run `yt-dlp -U`; if it persists install a JS runtime such as Deno (winget install DenoLand.Deno)",
    },
    {
      name: "warning unavailable does not override rate limit",
      input: {
        stderr:
          "WARNING: This is not available right now\nERROR: HTTP Error 429: Too Many Requests",
      },
      code: "RATE_LIMITED",
      retryable: true,
    },
    {
      name: "warning-only unavailable text is ignored",
      input: {
        stderr: "WARNING: The content is not available on this app",
      },
      code: "UNKNOWN",
      retryable: true,
    },
    {
      name: "age restricted",
      input: { stderr: "Sign in to confirm your age" },
      code: "AGE_RESTRICTED",
      retryable: false,
    },
    {
      name: "rate limited",
      input: { stderr: "HTTP Error 429: Too Many Requests" },
      code: "RATE_LIMITED",
      retryable: true,
    },
    {
      name: "bot check",
      input: { stderr: "Sign in to confirm you're not a bot" },
      code: "BOT_CHECK",
      retryable: true,
      hint: "update yt-dlp and try again",
    },
    {
      name: "403 extraction failure",
      input: {
        stderr:
          "ERROR: unable to download video data: HTTP Error 403: Forbidden",
      },
      code: "EXTRACTION_FAILED",
      retryable: true,
      hint: "run `yt-dlp -U`; if it persists install a JS runtime such as Deno (winget install DenoLand.Deno)",
    },
    {
      name: "network failure",
      input: { stderr: "Connection reset by peer" },
      code: "NETWORK",
      retryable: true,
    },
    {
      name: "unknown failure",
      input: { exitCode: 1, stderr: "unexpected output" },
      code: "UNKNOWN",
      retryable: true,
    },
  ];

  for (const entry of cases) {
    await t.test(entry.name, () => {
      const { name, input, ...expected } = entry;
      assert.deepEqual(classifyYtDlpFailure(input), {
        code: expected.code,
        retryable: expected.retryable,
        hint: expected.hint || "",
      });
    });
  }
});

test("classifier uses the first matching failure rule", () => {
  const result = classifyYtDlpFailure({
    timedOut: true,
    spawnError: { code: "ENOENT" },
    stderr: "Video unavailable",
  });

  assert.equal(result.code, "YTDLP_NOT_FOUND");
  assert.equal(result.retryable, false);
});

test("summarizeYtDlpError prefers the last error line and strips its source prefix", () => {
  const summary = summarizeYtDlpError(
    "ERROR: earlier failure\nERROR: [youtube] video-id: final failure",
    { code: "EXTRACTION_FAILED" },
  );

  assert.equal(summary, "final failure");
});

test("summarizeYtDlpError ignores warnings and falls back when stderr has no details", () => {
  assert.equal(
    summarizeYtDlpError("WARNING: only warning", { code: "UNKNOWN" }),
    "yt-dlp failed (UNKNOWN)",
  );
  assert.equal(summarizeYtDlpError("", { code: "TIMEOUT" }), "yt-dlp failed (TIMEOUT)");
});

test("summarizeYtDlpError limits long error details to 300 characters", () => {
  const summary = summarizeYtDlpError(
    `ERROR: ${"x".repeat(400)}`,
    { code: "UNKNOWN" },
  );

  assert.equal(summary.length, 300);
  assert.equal(summary, "x".repeat(300));
});
