import assert from "node:assert/strict";
import test from "node:test";
import {
  backoffMs,
  claimNextJob,
  completeJob,
  enqueueAcquireAudio,
  failJob,
  heartbeat,
  releaseJob,
} from "../services/job.service.js";

function createModels(song) {
  const jobs = [];
  let duplicate = false;
  let lastFindFilter;
  let lastUpdate;
  let lastOptions;
  const JobModel = {
    async create(data) {
      if (duplicate) {
        const error = new Error("duplicate active key");
        error.code = 11000;
        throw error;
      }
      const job = { _id: "job-1", ...data };
      jobs.push(job);
      return job;
    },
    async findOne(filter) {
      lastFindFilter = filter;
      return jobs.find((job) => job.activeKey === filter.activeKey) || null;
    },
    async findOneAndUpdate(filter, update, options) {
      lastFindFilter = filter;
      lastUpdate = update;
      lastOptions = options;
      if (!this.nextJob) return null;
      const job = this.nextJob;
      job.attempts += update.$inc.attempts;
      Object.assign(job, update.$set);
      return job;
    },
    async updateOne(filter, update) {
      lastFindFilter = filter;
      lastUpdate = update;
      return { matchedCount: 1, modifiedCount: 1 };
    },
    get lastFilter() {
      return lastFindFilter;
    },
    get lastUpdate() {
      return lastUpdate;
    },
    get lastOptions() {
      return lastOptions;
    },
  };
  const SongModel = {
    async updateOne(filter, update) {
      if (filter._id !== song._id) return { matchedCount: 0 };
      if (
        update.$set["audio.status"] === "queued" &&
        ["ready", "downloading", "uploading"].includes(song.audio.status)
      ) {
        return { matchedCount: 0 };
      }
      song.audio.status = update.$set["audio.status"];
      song.audio.progress = update.$set["audio.progress"];
      song.audio.error = update.$set["audio.error"];
      song.audio.errorCode = update.$set["audio.errorCode"];
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };

  return {
    JobModel,
    SongModel,
    jobs,
    setDuplicate: (value) => {
      duplicate = value;
    },
    getLastFindFilter: () => lastFindFilter,
    getLastUpdate: () => lastUpdate,
    getLastOptions: () => lastOptions,
  };
}

test("backoffMs applies exponential delays, caps at 15 minutes, and rate-limit minimum", () => {
  assert.equal(backoffMs(1, "NETWORK"), 30_000);
  assert.equal(backoffMs(2, "NETWORK"), 60_000);
  assert.equal(backoffMs(6, "NETWORK"), 15 * 60 * 1000);
  assert.equal(backoffMs(1, "RATE_LIMITED"), 5 * 60 * 1000);
  assert.equal(backoffMs(9, "RATE_LIMITED"), 15 * 60 * 1000);
});

test("enqueueAcquireAudio creates one queued job and resets song audio state", async () => {
  const song = {
    _id: "song-1",
    sourceId: "abcdefghijk",
    providers: { youtube: { sourceId: "abcdefghijk" } },
    audio: { status: "error", progress: 82, error: "old error", errorCode: "OLD" },
  };
  const models = createModels(song);

  const job = await enqueueAcquireAudio(song, models);

  assert.equal(job.type, "acquire_audio");
  assert.equal(job.status, "queued");
  assert.equal(job.songId, song._id);
  assert.equal(job.payload.videoId, "abcdefghijk");
  assert.equal(job.activeKey, "acquire_audio:song-1");
  assert.deepEqual(song.audio, {
    status: "queued",
    progress: 0,
    error: "",
    errorCode: "",
  });
  assert.equal(models.jobs.length, 1);
});

test("enqueueAcquireAudio returns the active job after a duplicate-key race", async () => {
  const song = {
    _id: "song-2",
    sourceId: "abcdefghijk",
    audio: { status: "error" },
  };
  const models = createModels(song);
  const existing = {
    _id: "job-existing",
    activeKey: "acquire_audio:song-2",
    status: "running",
  };
  models.jobs.push(existing);
  models.setDuplicate(true);

  const job = await enqueueAcquireAudio(song, models);

  assert.equal(job, existing);
  assert.deepEqual(models.getLastFindFilter(), {
    activeKey: "acquire_audio:song-2",
    status: { $in: ["queued", "running"] },
  });
});

test("enqueueAcquireAudio returns null for ready songs without creating a job", async () => {
  const song = {
    _id: "song-ready",
    sourceId: "abcdefghijk",
    audio: { status: "ready", progress: 100 },
  };
  const models = createModels(song);

  assert.equal(await enqueueAcquireAudio(song, models), null);
  assert.equal(models.jobs.length, 0);
});

test("enqueueAcquireAudio does not reset downloading or uploading songs", async () => {
  for (const status of ["downloading", "uploading"]) {
    const song = {
      _id: `song-${status}`,
      sourceId: "abcdefghijk",
      audio: { status, progress: 44, error: "keep" },
    };
    const models = createModels(song);

    await enqueueAcquireAudio(song, models);

    assert.equal(song.audio.status, status);
    assert.equal(song.audio.progress, 44);
    assert.equal(song.audio.error, "keep");
  }
});

test("claimNextJob atomically claims due jobs and expired leases in order", async () => {
  const job = {
    _id: "job-1",
    status: "queued",
    attempts: 0,
    maxAttempts: 3,
    runAfter: new Date(Date.now() - 1000),
    createdAt: new Date(Date.now() - 2000),
  };
  const model = createModels({ _id: "song-1", audio: {} }).JobModel;
  model.nextJob = job;

  const claimed = await claimNextJob("worker-a", 60_000, model);

  assert.equal(claimed.status, "running");
  assert.equal(claimed.claimedBy, "worker-a");
  assert.equal(claimed.attempts, 1);
  assert.ok(claimed.leaseExpiresAt instanceof Date);
  assert.deepEqual(model.nextJob && model.nextJob.status, "running");
  assert.equal(model.lastFilter.$or[0].status, "queued");
  assert.ok(model.lastFilter.$or[0].runAfter.$lte instanceof Date);
  assert.ok(model.lastFilter.$or[1].leaseExpiresAt.$lt instanceof Date);
  assert.ok(claimed.runAfter <= model.lastFilter.$or[0].runAfter.$lte);
  assert.deepEqual(model.lastUpdate.$inc, { attempts: 1 });
  assert.deepEqual(model.lastOptions, {
    new: true,
    sort: { runAfter: 1, createdAt: 1 },
  });
});

test("claimNextJob accepts an expired running lease", async () => {
  const now = new Date();
  const job = {
    _id: "job-expired",
    status: "running",
    attempts: 1,
    maxAttempts: 3,
    leaseExpiresAt: new Date(now.getTime() - 1000),
  };
  const model = createModels({ _id: "song-1", audio: {} }).JobModel;
  model.nextJob = job;

  assert.equal(await claimNextJob("worker-b", 30_000, model), job);
  assert.equal(model.lastFilter.$or[1].status, "running");
  assert.ok(model.lastFilter.$or[1].leaseExpiresAt.$lt instanceof Date);
});

test("claimNextJob fails a job that exceeds its maximum attempts", async () => {
  const job = {
    _id: "job-exhausted",
    songId: "song-1",
    status: "running",
    attempts: 3,
    maxAttempts: 2,
    claimedBy: "worker-a",
  };
  const song = { _id: "song-1", audio: { status: "downloading" } };
  const fake = createModels(song);
  const model = fake.JobModel;
  model.nextJob = job;

  assert.equal(
    await claimNextJob("worker-a", 30_000, model, fake.SongModel),
    null,
  );
  assert.equal(model.lastUpdate.$set.status, "failed");
  assert.equal(model.lastUpdate.$set.lastError.code, "LEASE_EXPIRED");
  assert.ok(model.lastUpdate.$set.finishedAt instanceof Date);
  assert.deepEqual(model.lastUpdate.$unset, {
    activeKey: 1,
    leaseExpiresAt: 1,
  });
  assert.equal(song.audio.status, "error");
  assert.equal(song.audio.errorCode, "LEASE_EXPIRED");
  assert.equal(song.audio.progress, 0);
});

test("heartbeat extends a lease only for its owner", async () => {
  const model = createModels({ _id: "song-1", audio: {} }).JobModel;

  await heartbeat("job-1", "worker-a", 30_000, model);

  assert.deepEqual(model.lastFilter, {
    _id: "job-1",
    status: "running",
    claimedBy: "worker-a",
  });
  assert.ok(model.lastUpdate.$set.leaseExpiresAt instanceof Date);
});

test("completeJob marks done and releases the active key and lease", async () => {
  const job = { _id: "job-1", status: "running", claimedBy: "worker-a" };
  const model = createModels({ _id: "song-1", audio: {} }).JobModel;

  await completeJob(job, model);

  assert.equal(model.lastUpdate.$set.status, "done");
  assert.ok(model.lastUpdate.$set.finishedAt instanceof Date);
  assert.deepEqual(model.lastUpdate.$unset, {
    activeKey: 1,
    leaseExpiresAt: 1,
  });
});

test("failJob schedules retryable failures below the attempt cap", async () => {
  const job = {
    _id: "job-1",
    status: "running",
    claimedBy: "worker-a",
    attempts: 2,
    maxAttempts: 3,
  };
  const model = createModels({ _id: "song-1", audio: {} }).JobModel;
  const before = Date.now();

  await failJob(
    job,
    { code: "NETWORK", message: "connection reset", retryable: true },
    model,
  );

  assert.equal(model.lastUpdate.$set.status, "queued");
  assert.equal(model.lastUpdate.$set.lastError.code, "NETWORK");
  assert.ok(model.lastUpdate.$set.runAfter.getTime() >= before + 60_000);
  assert.deepEqual(model.lastUpdate.$unset, {
    leaseExpiresAt: 1,
    claimedBy: 1,
  });
});

test("failJob marks non-retryable and exhausted failures failed", async (t) => {
  for (const error of [
    { code: "UNAVAILABLE", message: "gone", retryable: false },
    { code: "NETWORK", message: "failed", retryable: true, atCap: true },
  ]) {
    await t.test(error.code, async () => {
      const job = {
        _id: "job-1",
        status: "running",
        claimedBy: "worker-a",
        attempts: error.atCap ? 3 : 1,
        maxAttempts: 3,
      };
      const model = createModels({ _id: "song-1", audio: {} }).JobModel;

      await failJob(job, error, model);

      assert.equal(model.lastUpdate.$set.status, "failed");
      assert.ok(model.lastUpdate.$set.finishedAt instanceof Date);
      assert.deepEqual(model.lastUpdate.$unset, {
        activeKey: 1,
        leaseExpiresAt: 1,
        claimedBy: 1,
      });
    });
  }
});

test("releaseJob requeues without consuming an attempt", async () => {
  const job = {
    _id: "job-1",
    status: "running",
    claimedBy: "worker-a",
    attempts: 2,
  };
  const model = createModels({ _id: "song-1", audio: {} }).JobModel;

  await releaseJob(job, model);

  assert.equal(model.lastUpdate.$set.status, "queued");
  assert.equal(model.lastUpdate.$set.attempts, 1);
  assert.ok(model.lastUpdate.$set.runAfter instanceof Date);
  assert.deepEqual(model.lastUpdate.$unset, {
    leaseExpiresAt: 1,
    claimedBy: 1,
  });
});
