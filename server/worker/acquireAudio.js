import { spawn as spawnProcess } from "node:child_process";
import { createInterface } from "node:readline";
import os from "node:os";
import { readdir, rm, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import Song from "../models/Song.js";
import Job from "../models/Job.js";
import {
  completeJob,
  failJob,
  releaseJob,
} from "../services/job.service.js";
import {
  destroyAudioAsset,
  uploadAudioFile,
} from "../services/audio.service.js";
import {
  classifyYtDlpFailure,
  summarizeYtDlpError,
} from "../services/ytdlpErrors.js";

const STDERR_LIMIT_BYTES = 64 * 1024;
const PROGRESS_LINE =
  /^\[progress\]\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?|NA)\s+(\d+(?:\.\d+)?|NA)$/;
const defaultClock = {
  now: () => Date.now(),
  setTimeout,
  clearTimeout,
};

class SongMissingError extends Error {
  constructor() {
    super("Song was deleted while audio was being acquired");
    this.name = "SongMissingError";
  }
}

function isMissingDocumentError(error) {
  return (
    error instanceof SongMissingError ||
    error?.name === "DocumentNotFoundError"
  );
}

export function parseProgressLine(line) {
  const match = String(line).match(PROGRESS_LINE);
  if (!match) return null;

  const downloadedBytes = Number(match[1]);
  const parsedTotal =
    match[2] !== "NA"
      ? Number(match[2])
      : match[3] !== "NA"
        ? Number(match[3])
        : null;
  const totalBytes =
    Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : null;
  const percent =
    totalBytes !== null && Number.isFinite(downloadedBytes)
      ? Math.max(
          0,
          Math.min(99, Math.floor((downloadedBytes / totalBytes) * 100)),
        )
      : null;

  return { downloadedBytes, totalBytes, percent };
}

export function createProgressWriter({ songId, SongModel = Song, clock = defaultClock }) {
  let lastWriteAt = Number.NEGATIVE_INFINITY;
  let lastWrittenPercent = null;
  let pendingPercent = null;

  return {
    async accept(line) {
      const progress = parseProgressLine(line);
      if (!progress || progress.percent == null) return;
      if (progress.percent === lastWrittenPercent) return;

      pendingPercent = progress.percent;
      const now = clock.now();
      if (now - lastWriteAt < 1000) return;

      const percent = pendingPercent;
      pendingPercent = null;
      lastWriteAt = now;
      const result = await SongModel.updateOne(
        { _id: songId },
        { $set: { "audio.progress": percent } },
      );
      if (result?.matchedCount === 0) throw new SongMissingError();
      lastWrittenPercent = percent;
    },
  };
}

function createYtDlpError({ exitCode, stderr, spawnError, timedOut }) {
  const message = timedOut
    ? "yt-dlp exceeded the download timeout"
    : spawnError
      ? `yt-dlp could not start: ${spawnError.message}`
      : `yt-dlp exited with code ${exitCode}`;
  const error = new Error(message);
  Object.assign(error, { exitCode, stderr, spawnError, timedOut });
  return error;
}

function runYtDlp({
  binary,
  videoId,
  tmpDir,
  spawn = spawnProcess,
  clock = defaultClock,
  timeoutMs,
  onChild,
  progressWriter,
  SongModel,
  logger,
}) {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const args = [
    "-f",
    "bestaudio[ext=m4a]/bestaudio",
    "--no-playlist",
    "--newline",
    "--progress",
    "--progress-template",
    "download:[progress] %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s",
    "-o",
    path.join(tmpDir, "%(id)s.%(ext)s"),
    "--",
    url,
  ];
  const child = spawn(binary, args, {
    shell: false,
    cwd: tmpDir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  onChild(child);

  let stderr = Buffer.alloc(0);
  let spawnError = null;
  let timedOut = false;
  let progressError = null;
  let progressWarningLogged = false;
  let lineQueue = Promise.resolve();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    lineQueue = lineQueue
      .then(() => progressWriter.accept(line))
      .catch((error) => {
        if (error instanceof SongMissingError) {
          progressError = error;
          child.kill();
        } else if (!progressWarningLogged) {
          progressWarningLogged = true;
          logger.warn("Failed to update audio download progress:", error);
        }
      });
  });
  child.stderr.on("data", (chunk) => {
    stderr = Buffer.concat([stderr, Buffer.from(chunk)]).subarray(
      -STDERR_LIMIT_BYTES,
    );
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = clock.setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    const finish = async (exitCode) => {
      if (settled) return;
      settled = true;
      clock.clearTimeout(timeout);
      lines.close();
      onChild(null);
      await lineQueue;

      if (progressError) {
        reject(progressError);
        return;
      }

      const stderrText = stderr.toString("utf8");
      if (timedOut || spawnError || exitCode !== 0) {
        reject(
          createYtDlpError({
            exitCode,
            stderr: stderrText,
            spawnError,
            timedOut,
          }),
        );
        return;
      }

      resolve({ stderr: stderrText });
    };

    child.once("error", (error) => {
      spawnError = error;
      finish(null);
    });
    child.once("close", (exitCode) => {
      finish(exitCode);
    });
  });
}

async function findDownloadedFile(videoId, tmpDir, fs) {
  const prefix = `${videoId}.`;
  const names = await fs.readdir(tmpDir);
  for (const name of names) {
    if (
      !name.startsWith(prefix) ||
      /\.(?:part|ytdl)$/i.test(name)
    ) {
      continue;
    }

    const filePath = path.join(tmpDir, name);
    if ((await fs.stat(filePath)).isFile()) return filePath;
  }
  return null;
}

async function removeTemporaryFiles(videoId, filePath, tmpDir, fs, logger) {
  const paths = new Set(filePath ? [filePath] : []);
  if (videoId) {
    try {
      const names = await fs.readdir(tmpDir);
      for (const name of names) {
        if (name.startsWith(`${videoId}.`)) {
          paths.add(path.join(tmpDir, name));
        }
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        logger.error("Failed to list temporary audio files:", error);
      }
    }
  }

  for (const temporaryPath of paths) {
    try {
      await fs.rm(temporaryPath, { force: true });
    } catch (error) {
      logger.error(`Failed to delete temporary audio file ${temporaryPath}:`, error);
    }
  }
}

function logJob(logger, job, videoId, outcome, code, durationMs, message) {
  const entry = {
    jobId: String(job._id),
    videoId: videoId || "",
    outcome,
    code: code || "",
    duration: durationMs,
  };
  if (message) entry.message = message;
  logger.log(JSON.stringify(entry));
}

export async function acquireAudio(job, dependencies = {}) {
  const {
    SongModel = Song,
    JobModel = Job,
    spawn = spawnProcess,
    uploader = { upload: uploadAudioFile, destroy: destroyAudioAsset },
    fs = { readdir, rm, mkdir, stat },
    clock = defaultClock,
    binary = process.env.YTDLP_PATH || "yt-dlp",
    tmpDir =
      process.env.WORKER_TMP_DIR ||
      path.join(os.tmpdir(), "music-hub-worker"),
    timeoutMs = Number(process.env.DOWNLOAD_TIMEOUT_MS) || 10 * 60 * 1000,
    isShuttingDown = () => false,
    onChild = () => {},
    logger = console,
    complete = completeJob,
    fail = failJob,
    release = releaseJob,
  } = dependencies;
  const startedAt = clock.now();
  let song;
  let videoId = job.payload?.videoId;
  let filePath;
  let uploaded;
  let progressWriter;

  const completeDeletedSong = async (code = "") => {
    if (uploaded?.public_id) {
      try {
        await uploader.destroy(uploaded.public_id);
      } catch (error) {
        logger.error(`Failed to destroy audio asset ${uploaded.public_id}:`, error);
      }
    }
    await complete(job, JobModel);
    logJob(logger, job, videoId, "done", code, clock.now() - startedAt);
    return { handled: true };
  };

  const releaseForShutdown = async () => {
    if (song) {
      song.audio.status = "queued";
      song.audio.progress = 0;
      try {
        await song.save();
      } catch (error) {
        if (isMissingDocumentError(error)) return completeDeletedSong();
        logger.error(`Failed to reset song ${song._id} during shutdown:`, error);
      }
    }
    if (uploaded?.public_id) {
      try {
        await uploader.destroy(uploaded.public_id);
      } catch (error) {
        logger.error(`Failed to destroy audio asset ${uploaded.public_id}:`, error);
      }
    }
    await release(job, JobModel);
    logJob(
      logger,
      job,
      videoId,
      "released",
      "SHUTDOWN",
      clock.now() - startedAt,
    );
    return { handled: true };
  };

  try {
    song = await SongModel.findById(job.songId);
    if (!song || song.audio?.status === "ready") {
      return completeDeletedSong();
    }

    song.audio.status = "downloading";
    song.audio.progress = 0;
    song.audio.error = "";
    song.audio.errorCode = "";
    try {
      await song.save();
    } catch (error) {
      if (isMissingDocumentError(error)) return completeDeletedSong();
      throw error;
    }

    if (!/^[A-Za-z0-9_-]{11}$/.test(String(videoId || ""))) {
      const error = new Error("Invalid YouTube video ID");
      error.classification = {
        code: "INVALID_VIDEO_ID",
        retryable: false,
        hint: "",
      };
      throw error;
    }

    await fs.mkdir(tmpDir, { recursive: true });
    progressWriter = createProgressWriter({ songId: song._id, SongModel, clock });
    await runYtDlp({
      binary,
      videoId,
      tmpDir,
      spawn,
      clock,
      timeoutMs,
      onChild,
      progressWriter,
      SongModel,
      logger,
    });
    if (isShuttingDown()) return releaseForShutdown();

    filePath = await findDownloadedFile(videoId, tmpDir, fs);
    if (!filePath) {
      throw new Error("yt-dlp completed without producing an audio file");
    }

    song.audio.status = "uploading";
    song.audio.progress = 100;
    await song.save();
    uploaded = await uploader.upload(filePath);
    if (isShuttingDown()) return releaseForShutdown();
    if (!uploaded?.secure_url) {
      throw new Error("Cloudinary upload did not return an audio URL");
    }

    song.audio.url = uploaded.secure_url;
    song.audio.publicId = uploaded.public_id || "";
    song.audio.format = uploaded.format || "";
    song.audio.bytes = Number(uploaded.bytes) || 0;
    song.audio.status = "ready";
    song.audio.progress = 100;
    song.audio.error = "";
    song.audio.errorCode = "";
    try {
      await song.save();
    } catch (error) {
      if (isMissingDocumentError(error)) return completeDeletedSong();
      throw error;
    }

    return {
      handled: false,
      videoId,
      outcome: "done",
      durationMs: clock.now() - startedAt,
    };
  } catch (error) {
    if (isMissingDocumentError(error)) return completeDeletedSong();
    if (isShuttingDown()) return releaseForShutdown();

    const classification =
      error.classification ||
      classifyYtDlpFailure({
        exitCode: error.exitCode,
        stderr: error.stderr || error.message,
        spawnError: error.spawnError,
        timedOut: error.timedOut,
      });
    const stderr = error.stderr || "";
    const summary = summarizeYtDlpError(stderr, classification);
    const message = classification.hint
      ? `${summary} — ${classification.hint}`
      : summary;
    const willRetry =
      Boolean(classification.retryable) && job.attempts < job.maxAttempts;
    const stderrTail =
      stderr
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .slice(-20)
        .join("\n") || "<no stderr output>";
    logger.error(`yt-dlp stderr (last 20 lines):\n${stderrTail}`);

    if (song) {
      song.audio.status = willRetry ? "queued" : "error";
      song.audio.progress = 0;
      song.audio.error = message;
      song.audio.errorCode = classification.code;
      try {
        await song.save();
      } catch (saveError) {
        if (isMissingDocumentError(saveError)) {
          return completeDeletedSong(classification.code);
        }
        logger.error(`Failed to save audio failure for song ${song._id}:`, saveError);
      }
    }

    await fail(
      job,
      {
        code: classification.code,
        message: summary,
        retryable: classification.retryable,
      },
      JobModel,
    );
    logJob(
      logger,
      job,
      videoId,
      willRetry ? "queued" : "failed",
      classification.code,
      clock.now() - startedAt,
      summary,
    );
    return { handled: true, failed: true };
  } finally {
    await removeTemporaryFiles(videoId, filePath, tmpDir, fs, logger);
  }
}
