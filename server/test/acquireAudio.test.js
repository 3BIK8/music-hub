import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import path from "node:path";
import test from "node:test";
import {
  acquireAudio,
  createProgressWriter,
  parseProgressLine,
} from "../worker/acquireAudio.js";

const videoId = "abcdefghijk";

function createFakeSong({ missingOnSave } = {}) {
  let saveCount = 0;
  const savedStates = [];
  const song = {
    _id: "song-1",
    audio: {
      status: "queued",
      progress: 0,
      url: "",
      publicId: "",
      format: "",
      bytes: 0,
      error: "",
      errorCode: "",
    },
    async save() {
      saveCount += 1;
      if (saveCount === missingOnSave) {
        const error = new Error("Song was deleted");
        error.name = "DocumentNotFoundError";
        throw error;
      }
      savedStates.push({
        status: this.audio.status,
        progress: this.audio.progress,
        url: this.audio.url,
        publicId: this.audio.publicId,
      });
      return this;
    },
  };
  return { song, savedStates };
}

function createFakeSongModel(song) {
  const progressWrites = [];
  return {
    progressWrites,
    async findById(id) {
      return id === song._id ? song : null;
    },
    async updateOne(filter, update) {
      progressWrites.push({ filter, update });
      song.audio.progress = update.$set["audio.progress"];
      return { matchedCount: 1 };
    },
  };
}

function createFakeFs(names = [`${videoId}.m4a`]) {
  const removed = [];
  return {
    removed,
    async mkdir() {},
    async readdir() {
      return names;
    },
    async stat() {
      return { isFile: () => true };
    },
    async rm(filePath) {
      removed.push(filePath);
    },
  };
}

function createFakeSpawn({ exitCode = 0, lines = [], stderr = "" } = {}) {
  let invocation;
  const spawn = (binary, args, options) => {
    invocation = { binary, args, options };
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {
      child.killed = true;
      return true;
    };

    queueMicrotask(() => {
      for (const line of lines) child.stdout.write(`${line}\n`);
      if (stderr) child.stderr.write(stderr);
      child.stdout.end();
      child.stderr.end();
      child.emit("close", exitCode);
    });
    return child;
  };
  return { spawn, getInvocation: () => invocation };
}

const createLogger = () => ({
  entries: [],
  errors: [],
  warnings: [],
  log(message) {
    this.entries.push(message);
  },
  error(message) {
    this.errors.push(message);
  },
  warn(message) {
    this.warnings.push(message);
  },
});

function createJob() {
  return {
    _id: "job-1",
    songId: "song-1",
    payload: { videoId },
    attempts: 1,
    maxAttempts: 3,
    claimedBy: "worker-1",
  };
}

test("parseProgressLine handles byte totals, estimates, unknown totals, garbage, and the 99% cap", () => {
  assert.deepEqual(parseProgressLine("[progress] 50 100 NA"), {
    downloadedBytes: 50,
    totalBytes: 100,
    percent: 50,
  });
  assert.deepEqual(parseProgressLine("[progress] 25 NA 100"), {
    downloadedBytes: 25,
    totalBytes: 100,
    percent: 25,
  });
  assert.deepEqual(parseProgressLine("[progress] 123456 NA 5483221.25"), {
    downloadedBytes: 123456,
    totalBytes: 5483221.25,
    percent: 2,
  });
  assert.deepEqual(parseProgressLine("[progress] 123.75 200 NA"), {
    downloadedBytes: 123.75,
    totalBytes: 200,
    percent: 61,
  });
  assert.deepEqual(parseProgressLine("[progress] 10 NA NA"), {
    downloadedBytes: 10,
    totalBytes: null,
    percent: null,
  });
  assert.deepEqual(parseProgressLine("[progress] 10 0 NA"), {
    downloadedBytes: 10,
    totalBytes: null,
    percent: null,
  });
  assert.equal(
    parseProgressLine(`[progress] 10 ${"9".repeat(400)} NA`).totalBytes,
    null,
  );
  assert.equal(parseProgressLine("not progress"), null);
  assert.equal(parseProgressLine("[progress] 120 100 NA").percent, 99);
});

test("progress writer throttles updates and writes only changed percentages", async () => {
  let now = 1000;
  const writes = [];
  const writer = createProgressWriter({
    songId: "song-1",
    clock: { now: () => now },
    SongModel: {
      async updateOne(filter, update) {
        writes.push({ at: now, filter, update });
        return { matchedCount: 1 };
      },
    },
  });

  await writer.accept("[progress] 10 100 NA");
  now += 500;
  await writer.accept("[progress] 20 100 NA");
  now += 500;
  await writer.accept("[progress] 20 100 NA");
  now += 1000;
  await writer.accept("[progress] 20 100 NA");
  await writer.accept("[progress] 20 100 NA");
  now += 1000;
  await writer.accept("[progress] 30 100 NA");

  assert.deepEqual(
    writes.map(({ at, update }) => [at, update.$set["audio.progress"]]),
    [
      [1000, 10],
      [2000, 20],
      [4000, 30],
    ],
  );
  assert.ok(writes.every(({ filter }) => filter._id === "song-1"));
});

test("acquireAudio downloads, uploads, stores asset metadata, and deletes its temp file", async () => {
  const { song, savedStates } = createFakeSong();
  const SongModel = createFakeSongModel(song);
  const fakeSpawn = createFakeSpawn({
    lines: ["[progress] 50 100 NA"],
  });
  const fs = createFakeFs();
  const logger = createLogger();
  let uploadedPath;

  const result = await acquireAudio(createJob(), {
    SongModel,
    spawn: fakeSpawn.spawn,
    fs,
    tmpDir: "worker-temp",
    binary: "yt-dlp-test",
    timeoutMs: 10000,
    clock: {
      now: (() => {
        let time = 10_000;
        return () => time++;
      })(),
      setTimeout,
      clearTimeout,
    },
    uploader: {
      async upload(filePath) {
        uploadedPath = filePath;
        return {
          secure_url: "https://cloudinary.example/audio",
          public_id: "music-hub/audio/track",
          format: "m4a",
          bytes: 1234,
        };
      },
      async destroy() {},
    },
    logger,
  });

  assert.equal(result.handled, false);
  assert.equal(song.audio.status, "ready");
  assert.equal(song.audio.progress, 100);
  assert.equal(song.audio.url, "https://cloudinary.example/audio");
  assert.equal(song.audio.publicId, "music-hub/audio/track");
  assert.equal(song.audio.format, "m4a");
  assert.equal(song.audio.bytes, 1234);
  assert.deepEqual(
    savedStates.map((state) => state.status),
    ["downloading", "uploading", "ready"],
  );
  assert.equal(
    uploadedPath,
    path.join("worker-temp", `${videoId}.m4a`),
  );
  assert.deepEqual(fs.removed, [uploadedPath]);
  assert.equal(fakeSpawn.getInvocation().binary, "yt-dlp-test");
  assert.equal(fakeSpawn.getInvocation().options.shell, false);
  assert.deepEqual(fakeSpawn.getInvocation().args.slice(0, 8), [
    "-f",
    "bestaudio[ext=m4a]/bestaudio",
    "--no-playlist",
    "--newline",
    "--progress",
    "--progress-template",
    "download:[progress] %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s",
    "-o",
  ]);
  assert.equal(fakeSpawn.getInvocation().args.at(-2), "--");
  assert.equal(SongModel.progressWrites.length, 1);
});

test("a progress-write error warns but does not stop a healthy download", async () => {
  const { song } = createFakeSong();
  const SongModel = createFakeSongModel(song);
  SongModel.updateOne = async () => {
    throw new Error("progress database write failed");
  };
  const fakeSpawn = createFakeSpawn({
    lines: [
      "[progress] 10 100 NA",
      "[progress] 20 100 NA",
      "[progress] 30 100 NA",
    ],
  });
  const logger = createLogger();
  let uploadCount = 0;

  const result = await acquireAudio(createJob(), {
    SongModel,
    spawn: fakeSpawn.spawn,
    fs: createFakeFs(),
    tmpDir: "worker-temp",
    uploader: {
      async upload() {
        uploadCount += 1;
        return { secure_url: "https://cloudinary.example/audio" };
      },
      async destroy() {},
    },
    logger,
  });

  assert.equal(result.handled, false);
  assert.equal(song.audio.status, "ready");
  assert.equal(uploadCount, 1);
  assert.equal(logger.warnings.length, 1);
});

test("acquireAudio classifies failures and records retry state on the song", async () => {
  const { song } = createFakeSong();
  const SongModel = createFakeSongModel(song);
  const stderr = [
    ...Array.from({ length: 24 }, (_, index) => `diagnostic ${index}`),
    "ERROR: [youtube] abcdefghijk: unable to download video data: HTTP Error 403: Forbidden",
  ].join("\n");
  const fakeSpawn = createFakeSpawn({
    exitCode: 1,
    stderr,
  });
  const fs = createFakeFs([]);
  const logger = createLogger();
  let failure;

  const result = await acquireAudio(createJob(), {
    SongModel,
    spawn: fakeSpawn.spawn,
    fs,
    tmpDir: "worker-temp",
    logger,
    fail: async (_job, error) => {
      failure = error;
    },
  });

  assert.equal(result.failed, true);
  assert.equal(song.audio.status, "queued");
  assert.equal(song.audio.progress, 0);
  assert.equal(song.audio.errorCode, "EXTRACTION_FAILED");
  assert.ok(song.audio.error.startsWith("unable to download video data: HTTP Error 403"));
  assert.match(song.audio.error, /install a JS runtime such as Deno/);
  assert.equal(failure.code, "EXTRACTION_FAILED");
  assert.equal(failure.retryable, true);
  assert.equal(
    failure.message,
    "unable to download video data: HTTP Error 403: Forbidden",
  );
  assert.equal(logger.entries.length, 1);
  const jobLog = JSON.parse(logger.entries[0]);
  assert.equal(jobLog.outcome, "queued");
  assert.equal(jobLog.message, failure.message);
  assert.equal(logger.errors.length, 1);
  assert.ok(logger.errors[0].includes("diagnostic 5"));
  assert.ok(!logger.errors[0].includes("diagnostic 4"));
});

test("acquireAudio marks a non-retryable failure as terminal on the song", async () => {
  const { song } = createFakeSong();
  const SongModel = createFakeSongModel(song);
  const job = createJob();
  job.payload.videoId = "bad-id";
  let failure;

  const result = await acquireAudio(job, {
    SongModel,
    fs: createFakeFs([]),
    tmpDir: "worker-temp",
    fail: async (_job, error) => {
      failure = error;
    },
    logger: createLogger(),
  });

  assert.equal(result.failed, true);
  assert.equal(song.audio.status, "error");
  assert.equal(song.audio.errorCode, "INVALID_VIDEO_ID");
  assert.equal(song.audio.progress, 0);
  assert.equal(failure.retryable, false);
});

test("acquireAudio destroys an uploaded asset if the song is deleted before saving", async () => {
  const { song } = createFakeSong({ missingOnSave: 3 });
  const SongModel = createFakeSongModel(song);
  const fakeSpawn = createFakeSpawn();
  const fs = createFakeFs();
  let destroyedPublicId;
  let completed = 0;
  let failed = 0;

  const result = await acquireAudio(createJob(), {
    SongModel,
    spawn: fakeSpawn.spawn,
    fs,
    tmpDir: "worker-temp",
    uploader: {
      async upload() {
        return {
          secure_url: "https://cloudinary.example/audio",
          public_id: "music-hub/audio/deleted",
          format: "m4a",
          bytes: 99,
        };
      },
      async destroy(publicId) {
        destroyedPublicId = publicId;
      },
    },
    complete: async () => {
      completed += 1;
    },
    fail: async () => {
      failed += 1;
    },
    logger: createLogger(),
  });

  assert.equal(result.handled, true);
  assert.equal(destroyedPublicId, "music-hub/audio/deleted");
  assert.equal(completed, 1);
  assert.equal(failed, 0);
  assert.deepEqual(fs.removed, [path.join("worker-temp", `${videoId}.m4a`)]);
});
