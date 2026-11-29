import assert from "node:assert/strict";
import test from "node:test";
import Song from "../models/Song.js";
import { createOrGetSong } from "../services/song.service.js";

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
