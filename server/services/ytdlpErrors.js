export function classifyYtDlpFailure({
  exitCode,
  stderr,
  spawnError,
  timedOut,
}) {
  const output = String(stderr || "");
  if (spawnError?.code === "ENOENT") {
    return {
      code: "YTDLP_NOT_FOUND",
      retryable: false,
      hint: "install yt-dlp and put it on PATH or set YTDLP_PATH",
    };
  }
  if (timedOut) {
    return { code: "TIMEOUT", retryable: true, hint: "" };
  }
  if (
    /Video unavailable|Private video|no longer available|not available|has been removed|account.*terminated/i.test(
      output,
    )
  ) {
    return { code: "UNAVAILABLE", retryable: false, hint: "" };
  }
  if (/Sign in to confirm your age|age-restricted/i.test(output)) {
    return { code: "AGE_RESTRICTED", retryable: false, hint: "" };
  }
  if (/HTTP Error 429|Too Many Requests/i.test(output)) {
    return { code: "RATE_LIMITED", retryable: true, hint: "" };
  }
  if (/Sign in to confirm you.re not a bot/i.test(output)) {
    return {
      code: "BOT_CHECK",
      retryable: true,
      hint: "update yt-dlp and try again",
    };
  }
  if (
    /HTTP Error 403|unable to download video data|unable to extract|nsig|PO token|JS runtime/i.test(
      output,
    )
  ) {
    return {
      code: "EXTRACTION_FAILED",
      retryable: true,
      hint: "run `yt-dlp -U`; if it persists install a JS runtime such as Deno (winget install DenoLand.Deno)",
    };
  }
  if (
    /timed out|Connection reset|ECONNRESET|getaddrinfo|Temporary failure|Network is unreachable/i.test(
      output,
    )
  ) {
    return { code: "NETWORK", retryable: true, hint: "" };
  }
  return {
    code: "UNKNOWN",
    retryable: true,
    hint: "",
  };
}
