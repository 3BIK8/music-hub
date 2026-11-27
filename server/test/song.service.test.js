import assert from "node:assert/strict";
import test from "node:test";
import { createOrGetSong } from "../services/song.service.js";

const createFakeModel = () => {
  const songs = new Map();
  let findCount = 0;
  let createCount = 0;

  const model = {
    async findOne({ platform, sourceId }) {
      findCount += 1;
      return songs.get(`${platform}:${sourceId}`) || null;
    },
    async create(data) {
      createCount += 1;
      await Promise.resolve();

      const key = `${data.platform}:${data.sourceId}`;
      if (songs.has(key)) {
        const error = new Error("Duplicate source identity");
        error.code = 11000;
        throw error;
      }

      const song = { ...data, _id: key };
      songs.set(key, song);
      return song;
    },
  };

  return {
    model,
    songs,
    getFindCount: () => findCount,
    getCreateCount: () => createCount,
  };
};

test("concurrent creates return one new song and recover the duplicate-key race", async () => {
  const fake = createFakeModel();
  const data = {
    platform: "youtube",
    sourceId: "video-123",
    normalizedKey: "similar title",
    title: "A Song",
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
  assert.equal(fake.songs.size, 1);
  assert.equal(fake.getCreateCount(), 2);
  assert.equal(fake.getFindCount(), 3);
});
