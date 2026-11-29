import Job from "../models/Job.js";
import Song from "../models/Song.js";

const ACTIVE_STATUSES = ["queued", "running"];
const MAX_BACKOFF_MS = 15 * 60 * 1000;

export function backoffMs(attempts, code) {
  const attempt = Math.max(1, Number(attempts) || 1);
  const exponential = Math.min(
    MAX_BACKOFF_MS,
    30 * 1000 * 2 ** (attempt - 1),
  );
  return code === "RATE_LIMITED"
    ? Math.max(5 * 60 * 1000, exponential)
    : exponential;
}

export async function enqueueAcquireAudio(song, models = {}) {
  const JobModel = models.JobModel || Job;
  const SongModel = models.SongModel || Song;
  const currentStatus = song.audio?.status;
  if (currentStatus === "ready") return null;

  const activeKey = `acquire_audio:${song._id}`;
  let job;
  try {
    job = await JobModel.create({
      type: "acquire_audio",
      songId: song._id,
      payload: {
        videoId:
          song.providers?.youtube?.sourceId ||
          song.audio?.sourceId ||
          song.sourceId,
      },
      status: "queued",
      activeKey,
    });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    job = await JobModel.findOne({
      activeKey,
      status: { $in: ACTIVE_STATUSES },
    });
    if (!job) throw error;
  }

  if (currentStatus !== "downloading" && currentStatus !== "uploading") {
    const result = await SongModel.updateOne(
      {
        _id: song._id,
        "audio.status": {
          $nin: ["ready", "downloading", "uploading"],
        },
      },
      {
        $set: {
          "audio.status": "queued",
          "audio.progress": 0,
          "audio.error": "",
          "audio.errorCode": "",
        },
      },
    );
    if (result?.matchedCount !== 0) {
      song.audio.status = "queued";
      song.audio.progress = 0;
      song.audio.error = "";
      song.audio.errorCode = "";
    }
  }

  return job;
}

export async function claimNextJob(
  workerId,
  leaseMs,
  model = Job,
  songModel = Song,
) {
  const now = new Date();
  const job = await model.findOneAndUpdate(
    {
      $or: [
        { status: "queued", runAfter: { $lte: now } },
        { status: "running", leaseExpiresAt: { $lt: now } },
      ],
    },
    {
      $set: {
        status: "running",
        claimedBy: workerId,
        leaseExpiresAt: new Date(now.getTime() + leaseMs),
      },
      $inc: { attempts: 1 },
    },
    {
      new: true,
      sort: { runAfter: 1, createdAt: 1 },
    },
  );

  if (!job) return null;
  if (job.attempts > job.maxAttempts) {
    await model.updateOne(
      { _id: job._id, status: "running", claimedBy: workerId },
      {
        $set: {
          status: "failed",
          finishedAt: now,
          lastError: {
            code: "LEASE_EXPIRED",
            message: "Job exceeded its maximum attempts after lease expiry",
          },
        },
        $unset: { activeKey: 1, leaseExpiresAt: 1 },
      },
    );
    await songModel.updateOne(
      {
        _id: job.songId,
        "audio.status": { $nin: ["ready", "error"] },
      },
      {
        $set: {
          "audio.status": "error",
          "audio.error": "Worker lease expired too many times",
          "audio.errorCode": "LEASE_EXPIRED",
          "audio.progress": 0,
        },
      },
    );
    return null;
  }

  return job;
}

export async function heartbeat(jobId, workerId, leaseMs, model = Job) {
  const now = new Date();
  return model.updateOne(
    { _id: jobId, status: "running", claimedBy: workerId },
    { $set: { leaseExpiresAt: new Date(now.getTime() + leaseMs) } },
  );
}

export async function completeJob(job, model = Job) {
  return model.updateOne(
    { _id: job._id, status: "running", claimedBy: job.claimedBy },
    {
      $set: { status: "done", finishedAt: new Date() },
      $unset: { activeKey: 1, leaseExpiresAt: 1 },
    },
  );
}

export async function failJob(job, error, model = Job) {
  const now = new Date();
  const lastError = {
    code: error.code || "UNKNOWN",
    message: error.message || String(error),
  };
  const retryable =
    Boolean(error.retryable) && job.attempts < job.maxAttempts;

  if (retryable) {
    return model.updateOne(
      { _id: job._id, status: "running", claimedBy: job.claimedBy },
      {
        $set: {
          status: "queued",
          runAfter: new Date(now.getTime() + backoffMs(job.attempts, error.code)),
          lastError,
        },
        $unset: { leaseExpiresAt: 1, claimedBy: 1 },
      },
    );
  }

  return model.updateOne(
    { _id: job._id, status: "running", claimedBy: job.claimedBy },
    {
      $set: {
        status: "failed",
        finishedAt: now,
        lastError,
      },
      $unset: { activeKey: 1, leaseExpiresAt: 1, claimedBy: 1 },
    },
  );
}

export async function releaseJob(job, model = Job) {
  return model.updateOne(
    { _id: job._id, status: "running", claimedBy: job.claimedBy },
    {
      $set: {
        status: "queued",
        attempts: Math.max(0, job.attempts - 1),
        runAfter: new Date(),
      },
      $unset: { leaseExpiresAt: 1, claimedBy: 1 },
    },
  );
}
