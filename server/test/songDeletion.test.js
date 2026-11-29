import assert from "node:assert/strict";
import test from "node:test";
import { deleteSongFromLibrary } from "../services/songDeletion.service.js";

test("deleteSongFromLibrary removes playlist references before the audio asset", async () => {
  const actions = [];
  const deletedSong = {
    _id: "song-1",
    audio: { publicId: "music-hub/audio/track-1" },
  };
  const result = await deleteSongFromLibrary("song-1", {
    SongModel: {
      async findByIdAndDelete(id) {
        actions.push(["deleteSong", id]);
        return deletedSong;
      },
    },
    PlaylistModel: {
      async updateMany(filter, update) {
        actions.push(["pullPlaylist", filter, update]);
      },
    },
    async destroyAsset(publicId) {
      actions.push(["destroyAsset", publicId]);
    },
    logger: { error() {} },
  });

  assert.equal(result, deletedSong);
  assert.deepEqual(actions, [
    ["deleteSong", "song-1"],
    [
      "pullPlaylist",
      { songs: "song-1" },
      { $pull: { songs: "song-1" } },
    ],
    ["destroyAsset", "music-hub/audio/track-1"],
  ]);
});

test("Cloudinary deletion errors are logged without failing song deletion", async () => {
  const loggedErrors = [];
  const deletedSong = {
    _id: "song-2",
    audio: { publicId: "music-hub/audio/track-2" },
  };
  const result = await deleteSongFromLibrary("song-2", {
    SongModel: {
      async findByIdAndDelete() {
        return deletedSong;
      },
    },
    PlaylistModel: {
      async updateMany() {},
    },
    async destroyAsset() {
      throw new Error("Cloudinary unavailable");
    },
    logger: {
      error(...args) {
        loggedErrors.push(args);
      },
    },
  });

  assert.equal(result, deletedSong);
  assert.equal(loggedErrors.length, 1);
  assert.match(loggedErrors[0][0], /music-hub\/audio\/track-2/);
});

test("song deletion skips Cloudinary when the document has no public ID", async () => {
  let destroyCount = 0;
  const deletedSong = { _id: "song-3", audio: {} };

  await deleteSongFromLibrary("song-3", {
    SongModel: {
      async findByIdAndDelete() {
        return deletedSong;
      },
    },
    PlaylistModel: {
      async updateMany() {},
    },
    async destroyAsset() {
      destroyCount += 1;
    },
    logger: { error() {} },
  });

  assert.equal(destroyCount, 0);
});
