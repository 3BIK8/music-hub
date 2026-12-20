import os from "node:os";
import dns from "node:dns/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn as spawnProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import dotenv from "dotenv";

dns.setServers(["1.1.1.1"]); // same Atlas DNS workaround as server.js
const serverDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function readPositiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getConcurrency(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.min(2, Math.max(1, Math.floor(parsed)))
    : 1;
}

function getYtDlpVersion(binary, spawn) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(binary, ["--version"], {
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ version: "", error });
      return;
    }

    let output = "";
    let spawnError;
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", (code) => {
      resolve({
        version: code === 0 ? output.trim() : "",
        error:
          spawnError ||
          (code === 0
            ? null
            : new Error(`yt-dlp --version exited with ${code}`)),
      });
    });
  });
}

function warnIfYtDlpIsOld(version, logger, now = Date.now()) {
  const match = version.match(/\b(\d{4}\.\d{2}\.\d{2})\b/);
  if (!match) return;

  const versionDate = new Date(`${match[1]}T00:00:00.000Z`);
  const ageDays = (now - versionDate.getTime()) / (24 * 60 * 60 * 1000);
  if (Number.isFinite(ageDays) && ageDays > 90) {
    logger.warn(
      `yt-dlp is ${Math.floor(ageDays)} days old; consider updating it.`,
    );
  }
}

async function removeOldTemporaryFiles(tmpDir, fs, now) {
  await fs.mkdir(tmpDir, { recursive: true });
  const names = await fs.readdir(tmpDir);
  for (const name of names) {
    const filePath = path.join(tmpDir, name);
    const details = await fs.stat(filePath);
    if (details.isFile() && now - details.mtimeMs > 60 * 60 * 1000) {
      await fs.rm(filePath, { force: true });
    }
  }
}

export async function startWorker(options = {}) {
  dotenv.config({ path: path.resolve(serverDirectory, ".env") });
  const env = options.env || process.env;
  const spawn = options.spawn || spawnProcess;
  const fs = options.fs || { mkdir, readdir, rm, stat };
  const logger = options.logger || console;
  const tmpDir = env.WORKER_TMP_DIR
    ? path.resolve(env.WORKER_TMP_DIR)
    : path.join(os.tmpdir(), "music-hub-worker");
  const binary = env.YTDLP_PATH || "yt-dlp";
  const leaseMs = readPositiveNumber(env.WORKER_LEASE_MS, 5 * 60 * 1000);
  const timeoutMs = readPositiveNumber(env.DOWNLOAD_TIMEOUT_MS, 10 * 60 * 1000);
  const concurrency = getConcurrency(env.WORKER_CONCURRENCY);
  const [
    { default: mongoose },
    { default: Job },
    { default: Song },
    jobService,
    acquireService,
  ] = await Promise.all([
    import("mongoose"),
    import("../models/Job.js"),
    import("../models/Song.js"),
    import("../services/job.service.js"),
    import("./acquireAudio.js"),
  ]);

  const versionResult = await getYtDlpVersion(binary, spawn);
  if (versionResult.version) {
    logger.log(`yt-dlp version: ${versionResult.version}`);
    warnIfYtDlpIsOld(versionResult.version, logger);
  } else {
    logger.warn(
      `Could not read yt-dlp version: ${versionResult.error?.message || "unknown error"}`,
    );
  }

  await removeOldTemporaryFiles(tmpDir, fs, Date.now());
  await mongoose.connect(env.MONGO_URI);
  logger.log(
    `Audio worker connected (concurrency ${concurrency}, lease ${leaseMs}ms)`,
  );

  const workerId = `${os.hostname()}-${process.pid}`;
  const activeJobs = new Map();
  let stopping = false;
  let resolveShutdown;
  const shutdownSignal = new Promise((resolve) => {
    resolveShutdown = resolve;
  });

  const handleShutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    logger.log(`Received ${signal}; stopping audio worker`);
    for (const active of activeJobs.values()) {
      active.child?.kill();
    }
    resolveShutdown();
  };
  const onSigint = () => handleShutdown("SIGINT");
  const onSigterm = () => handleShutdown("SIGTERM");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  async function processJob(job) {
    const key = String(job._id);
    const active = { job, child: null };
    activeJobs.set(key, active);
    const heartbeatTimer = setInterval(
      async () => {
        try {
          const result = await jobService.heartbeat(
            job._id,
            workerId,
            leaseMs,
            Job,
          );
          if (result.matchedCount === 0) active.child?.kill();
        } catch (error) {
          logger.error(`Job ${key} heartbeat failed:`, error);
        }
      },
      Math.max(1, Math.floor(leaseMs / 3)),
    );

    try {
      const result = await acquireService.acquireAudio(job, {
        SongModel: Song,
        JobModel: Job,
        spawn,
        tmpDir,
        binary,
        timeoutMs,
        isShuttingDown: () => stopping,
        onChild: (child) => {
          active.child = child;
          if (stopping) child?.kill();
        },
        logger,
      });
      if (!result?.handled) {
        await jobService.completeJob(job, Job);
        logger.log(
          JSON.stringify({
            jobId: key,
            videoId: result.videoId,
            outcome: "done",
            code: "",
            duration: result.durationMs,
          }),
        );
      }
    } catch (error) {
      logger.error(`Unexpected worker failure for job ${key}:`, error);
      await jobService.failJob(
        job,
        {
          code: "WORKER_ERROR",
          message: error.message,
          retryable: true,
        },
        Job,
      );
    } finally {
      clearInterval(heartbeatTimer);
      activeJobs.delete(key);
    }
  }

  async function runLoop() {
    while (!stopping) {
      try {
        const job = await jobService.claimNextJob(workerId, leaseMs, Job, Song);
        if (!job) {
          await sleep(2000);
          continue;
        }
        if (stopping) {
          await jobService.releaseJob(job, Job);
          continue;
        }
        await processJob(job);
      } catch (error) {
        logger.error("Audio worker loop failed:", error);
        await sleep(2000);
      }
    }
  }

  const loops = Array.from({ length: concurrency }, () => runLoop());
  await shutdownSignal;
  await Promise.all(loops);
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
  await mongoose.disconnect();
  logger.log("Audio worker disconnected");
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : "";
if (import.meta.url === invokedPath) {
  startWorker().catch((error) => {
    console.error("Audio worker failed to start:", error);
    process.exitCode = 1;
  });
}
