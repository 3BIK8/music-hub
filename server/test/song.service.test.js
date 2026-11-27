import assert from "node:assert/strict";
import test from "node:test";
import Song from "../models/Song.js";
import {
  claimAudioDownload,
  createOrGetSong,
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
      const allowedStatuses = filter["audio.status"].$in;
      const matches = allowedStatuses.some(
        (allowedStatus) =>
          allowedStatus === currentStatus ||
          (allowedStatus === null &&
            (currentStatus === null || currentStatus === undefined)),
      );
      if (!matches) return Promise.resolve(null);

      song.audio.status = update.$set["audio.status"];
      song.audio.error = update.$set["audio.error"];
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
  assert.deepEqual(fake.getLastFilter(), {
    _id: "song-123",
    "audio.status": { $in: ["error", "pending", null] },
  });
  assert.deepEqual(fake.getLastUpdate(), {
    $set: { "audio.status": "downloading", "audio.error": "" },
  });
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
