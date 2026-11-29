import assert from "node:assert/strict";
import test from "node:test";
import Song from "../models/Song.js";
import {
  DOWNLOAD_LEASE_MS,
  claimAudioDownload,
  createOrGetSong,
  resetStaleDownloads,
} from "../services/song.service.js";

const createFakeModel = () => {
  const songs = new Map();
  let upsertCount = 0;
  let findCount = 0;
  let releaseUpserts;
  const upsertBarrier = new Promise((resolve) => {
    releaseUpserts = resolve;
  });
  let lastUpdate;
  let lastOptions;

  const model = {
    async findOne({ platform, sourceId }) {
      findCount += 1;
      return songs.get(`${platform}:${sourceId}`) || null;
    },
    async findOneAndUpdate({ platform, sourceId }, update, options) {
      upsertCount += 1;
      lastUpdate = update;
      lastOptions = options;
      if (upsertCount === 2) releaseUpserts();
      await upsertBarrier;

      const key = `${platform}:${sourceId}`;
      if (songs.has(key)) {
        const error = new Error("Duplicate source identity");
        error.code = 11000;
        throw error;
      }

      const song = { ...update.$setOnInsert, _id: key };
      songs.set(key, song);
      return {
        value: song,
        lastErrorObject: { updatedExisting: false, upserted: key },
      };
    },
  };

  return {
    model,
    songs,
    getFindCount: () => findCount,
    getUpsertCount: () => upsertCount,
    getLastUpdate: () => lastUpdate,
    getLastOptions: () => lastOptions,
  };
};

const createFakeAudioModel = (status) => {
  const song = {
    _id: "song-123",
    audio: {
      ...(status === undefined ? {} : { status }),
      ...(status === "downloading" ? { claimedAt: new Date() } : {}),
      error: "previous failure",
    },
  };
  let lastFilter;
  let lastUpdate;
  let lastOptions;

  const model = {
    findOneAndUpdate(filter, update, options) {
      lastFilter = filter;
      lastUpdate = update;
      lastOptions = options;

      const currentStatus = song.audio.status;
      const matches = filter.$or.some((branch) => {
        const allowedStatuses = branch["audio.status"]?.$in;
        if (allowedStatuses) {
          return allowedStatuses.some(
            (allowedStatus) =>
              allowedStatus === currentStatus ||
              (allowedStatus === null &&
                (currentStatus === null || currentStatus === undefined)),
          );
        }

        if (branch["audio.status"] !== currentStatus) return false;
        return branch.$or.some((condition) => {
          const claimedAtCondition = condition["audio.claimedAt"];
          if (!claimedAtCondition) return false;
          if (claimedAtCondition.$exists === false) {
            return song.audio.claimedAt === undefined;
          }
          if (claimedAtCondition === null) {
            return (
              song.audio.claimedAt === null ||
              song.audio.claimedAt === undefined
            );
          }
          return (
            claimedAtCondition.$lte &&
            song.audio.claimedAt instanceof Date &&
            song.audio.claimedAt <= claimedAtCondition.$lte
          );
        });
      });
      if (!matches) return Promise.resolve(null);

      song.audio.status = update.$set["audio.status"];
      song.audio.error = update.$set["audio.error"];
      song.audio.claimedAt = update.$set["audio.claimedAt"];
      return Promise.resolve({
        ...song,
        audio: { ...song.audio },
      });
    },
  };

  return {
    model,
    song,
    getLastFilter: () => lastFilter,
    getLastUpdate: () => lastUpdate,
    getLastOptions: () => lastOptions,
  };
};

const createFakeLeasedAudioModel = (claimedAt) => {
  const song = {
    _id: "song-123",
    audio: { status: "downloading", claimedAt },
  };
  let filter;

  const matchesFilter = (candidate) => {
    return candidate.$or.some((branch) => {
      if (branch["audio.status"] !== "downloading") return false;
      return branch.$or.some((condition) => {
        const lease = condition["audio.claimedAt"];
        if (!lease) return false;
        if (lease.$exists === false) return song.audio.claimedAt === undefined;
        if (lease === null) {
          return (
            song.audio.claimedAt === null ||
            song.audio.claimedAt === undefined
          );
        }
        return (
          lease.$lte &&
          song.audio.claimedAt instanceof Date &&
          song.audio.claimedAt <= lease.$lte
        );
      });
    });
  };

  const model = {
    findOneAndUpdate(candidate, update) {
      filter = candidate;
      if (!matchesFilter(candidate)) return Promise.resolve(null);
      song.audio.status = update.$set["audio.status"];
      song.audio.error = update.$set["audio.error"];
      song.audio.claimedAt = update.$set["audio.claimedAt"];
      return Promise.resolve({ ...song, audio: { ...song.audio } });
    },
  };

  return { model, song, getFilter: () => filter };
};

test("concurrent creates return one new song and recover the duplicate-key race", async () => {
  const fake = createFakeModel();
  const data = {
    platform: "youtube",
    sourceId: "video-123",
    normalizedKey: "similar title",
    title: "A Song",
    audio: { status: "processing", url: "" },
    providers: { youtube: { sourceId: "video-123" }, spotify: null },
  };

  const results = await Promise.all([
    createOrGetSong(data, fake.model),
    createOrGetSong(data, fake.model),
  ]);

  assert.equal(results.filter((result) => !result.isExisting).length, 1);
  assert.equal(results.filter((result) => result.isExisting).length, 1);
  assert.equal(results[0].song, results[1].song);
  assert.equal(results[0].song.songId, "youtube_video-123");
  assert.equal(results[0].song.audioKey, "youtube_video-123");
  assert.equal(results[0].song.audio.status, "processing");
  assert.deepEqual(results[0].song.providers, data.providers);
  assert.equal(fake.songs.size, 1);
  assert.equal(fake.getUpsertCount(), 2);
  assert.equal(fake.getFindCount(), 1);
  assert.deepEqual(fake.getLastUpdate().$setOnInsert, {
    ...data,
    songId: "youtube_video-123",
    audioKey: "youtube_video-123",
  });
  assert.deepEqual(fake.getLastOptions(), {
    upsert: true,
    new: true,
    setDefaultsOnInsert: true,
    includeResultMetadata: true,
  });
});

test("Song schema supplies timestamps, audio status, and provider paths", () => {
  assert.equal(Song.schema.options.timestamps, true);
  assert.ok(Song.schema.path("createdAt"));
  assert.ok(Song.schema.path("updatedAt"));
  assert.ok(Song.schema.path("audio.status"));
  assert.ok(Song.schema.path("providers.youtube"));
  assert.ok(Song.schema.path("providers.spotify"));
  assert.equal(
    Song.schema.path("audio").schema.path("status").defaultValue,
    "pending",
  );
});

test("claimAudioDownload retries a song whose audio status is error", async () => {
  const fake = createFakeAudioModel("error");

  const claimed = await claimAudioDownload(fake.song._id, fake.model);

  assert.equal(claimed.audio.status, "downloading");
  assert.equal(claimed.audio.error, "");
  assert.equal(fake.getLastFilter()._id, "song-123");
  assert.deepEqual(fake.getLastFilter().$or[0], {
    "audio.status": { $in: ["error", "pending", null] },
  });
  assert.deepEqual(fake.getLastUpdate(), {
    $set: {
      "audio.status": "downloading",
      "audio.error": "",
      "audio.claimedAt": fake.getLastUpdate().$set["audio.claimedAt"],
    },
  });
  assert.ok(fake.getLastUpdate().$set["audio.claimedAt"] instanceof Date);
  assert.deepEqual(fake.getLastOptions(), { new: true });
});

test("claimAudioDownload retries a song with a missing audio status", async () => {
  const fake = createFakeAudioModel(undefined);

  const claimed = await claimAudioDownload(fake.song._id, fake.model);

  assert.equal(claimed.audio.status, "downloading");
});

test("claimAudioDownload does not retry downloading or ready songs", async () => {
  for (const status of ["downloading", "ready"]) {
    const fake = createFakeAudioModel(status);

    assert.equal(await claimAudioDownload(fake.song._id, fake.model), null);
    assert.equal(fake.song.audio.status, status);
  }
});

test("only one concurrent retry can start a download", async () => {
  const fake = createFakeAudioModel("error");
  let downloadCount = 0;
  const retry = async () => {
    const claimed = await claimAudioDownload(fake.song._id, fake.model);
    if (!claimed) return false;
    downloadCount += 1;
    return true;
  };

  const results = await Promise.all([retry(), retry()]);

  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(downloadCount, 1);
});

test("claimAudioDownload reclaims a downloading song after its lease expires", async () => {
  const claimedAt = new Date(Date.now() - DOWNLOAD_LEASE_MS - 1000);
  const fake = createFakeLeasedAudioModel(claimedAt);

  const claimed = await claimAudioDownload(fake.song._id, fake.model);

  assert.equal(claimed.audio.status, "downloading");
  assert.ok(claimed.audio.claimedAt > claimedAt);
  const staleLease = fake.getFilter().$or[1].$or[2]["audio.claimedAt"].$lte;
  assert.ok(staleLease instanceof Date);
  assert.equal(Date.now() - staleLease.getTime() >= DOWNLOAD_LEASE_MS - 100, true);
});

test("claimAudioDownload does not reclaim a downloading song with a fresh lease", async () => {
  const fake = createFakeLeasedAudioModel(new Date());

  assert.equal(await claimAudioDownload(fake.song._id, fake.model), null);
});

test("resetStaleDownloads updates only songs currently downloading", async () => {
  const songs = [
    { audio: { status: "downloading" } },
    { audio: { status: "ready" } },
    { audio: { status: "error" } },
  ];
  let filter;
  let update;
  const model = {
    async updateMany(candidate, changes) {
      filter = candidate;
      update = changes;
      const selected = songs.filter(
        (song) => song.audio.status === candidate["audio.status"],
      );
      selected.forEach((song) => {
        song.audio.status = changes.$set["audio.status"];
        song.audio.error = changes.$set["audio.error"];
      });
      return { modifiedCount: selected.length };
    },
  };

  const result = await resetStaleDownloads(model);

  assert.deepEqual(filter, { "audio.status": "downloading" });
  assert.deepEqual(update, {
    $set: {
      "audio.status": "error",
      "audio.error": "Interrupted by server restart",
    },
  });
  assert.equal(result.modifiedCount, 1);
  assert.equal(songs[0].audio.status, "error");
  assert.equal(songs[1].audio.status, "ready");
  assert.equal(songs[2].audio.error, undefined);
});
