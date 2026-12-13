import assert from "node:assert/strict";
import test from "node:test";
import { getSongStatuses } from "../services/songStatus.service.js";
import {
  ACTIVE_STATUSES,
  applyStatusPatches,
  getActiveSongIds,
  getAudioView,
  nextPollDelay,
} from "../../client/src/utils/songStatus.mjs";

const objectId = (last) => `0000000000000000000000${last}`;

function fakeSongModel(result) {
  const calls = { filter: null, selection: null, leaned: false };
  const query = {
    select(selection) {
      calls.selection = selection;
      return this;
    },
    lean() {
      calls.leaned = true;
      return result;
    },
  };
  return {
    calls,
    find(filter) {
      calls.filter = filter;
      return query;
    },
  };
}

test("getSongStatuses drops invalid IDs and de-duplicates valid IDs", async () => {
  const model = fakeSongModel([]);
  await getSongStatuses(
    [objectId("01"), "invalid", objectId("01").toUpperCase(), objectId("02")],
    model,
  );

  assert.deepEqual(model.calls.filter, {
    _id: { $in: [objectId("01"), objectId("02")] },
  });
  assert.equal(model.calls.selection, "songId audio");
  assert.equal(model.calls.leaned, true);
});

test("getSongStatuses caps the query at 100 IDs", async () => {
  const model = fakeSongModel([]);
  const ids = Array.from({ length: 105 }, (_, index) =>
    index.toString(16).padStart(24, "0"),
  );

  await getSongStatuses(ids, model);

  assert.equal(model.calls.filter._id.$in.length, 100);
  assert.deepEqual(model.calls.filter._id.$in, ids.slice(0, 100));
});

test("getSongStatuses returns the full selected status records", async () => {
  const audio = {
    status: "downloading",
    progress: 42,
    url: "",
    error: "",
    errorCode: "",
  };
  const records = [{ _id: objectId("01"), songId: "youtube_video", audio }];
  const model = fakeSongModel(records);

  assert.equal(await getSongStatuses(objectId("01"), model), records);
});

test("getSongStatuses returns an empty list without querying all-invalid IDs", async () => {
  const model = fakeSongModel([]);

  assert.deepEqual(await getSongStatuses("invalid,also-invalid", model), []);
  assert.equal(model.calls.filter, null);
});

test("getAudioView maps ready, waiting, downloading, saving, and error states", () => {
  assert.deepEqual(getAudioView({ audio: { status: "ready", url: "/audio" } }), {
    state: "ready",
    label: "",
    percent: null,
    canPlay: true,
    canRetry: false,
    errorText: "",
  });

  for (const status of ["queued", "pending", "processing"]) {
    assert.equal(getAudioView({ audio: { status } }).state, "waiting");
  }
  assert.equal(getAudioView({}).label, "Waiting…");
  assert.equal(
    getAudioView({ audio: { status: "ready", url: "" } }).state,
    "waiting",
  );

  assert.deepEqual(
    getAudioView({ audio: { status: "downloading", progress: "45.9" } }),
    {
      state: "downloading",
      label: "45%",
      percent: 45,
      canPlay: false,
      canRetry: false,
      errorText: "",
    },
  );
  assert.equal(
    getAudioView({ audio: { status: "downloading", progress: 150 } }).percent,
    99,
  );

  assert.deepEqual(getAudioView({ audio: { status: "uploading" } }), {
    state: "saving",
    label: "Saving…",
    percent: 100,
    canPlay: false,
    canRetry: false,
    errorText: "",
  });

  const errorView = getAudioView({
    audio: { status: "error", error: `  ${"x".repeat(150)}  ` },
  });
  assert.equal(errorView.state, "error");
  assert.equal(errorView.canRetry, true);
  assert.equal(errorView.errorText.length, 140);
  assert.equal(
    getAudioView({ audio: { status: "error", error: "  " } }).errorText,
    "Download failed",
  );
});

test("getActiveSongIds combines active library and queue IDs without placeholders", () => {
  const ids = getActiveSongIds(
    [
      { _id: "library-1", audio: { status: "queued" } },
      { _id: "library-2", audio: { status: "ready" } },
      { audio: { status: "pending" } },
      { _id: "shared", audio: { status: "processing" } },
    ],
    [
      { _id: "shared", audio: { status: "downloading" } },
      { _id: "queue-1", audio: { status: "uploading" } },
      { songId: "optimistic", audio: { status: "queued" } },
    ],
  );

  assert.deepEqual(ACTIVE_STATUSES, [
    "queued",
    "downloading",
    "uploading",
    "processing",
    "pending",
  ]);
  assert.deepEqual(ids, ["library-1", "shared", "queue-1"]);
});

test("applyStatusPatches preserves references when status fields are unchanged", () => {
  const song = {
    _id: "song-1",
    title: "Keep title",
    audio: { status: "downloading", progress: 20, url: "", error: "", errorCode: "" },
  };
  const list = [song];

  assert.equal(
    applyStatusPatches(list, [
      {
        _id: "song-1",
        audio: {
          ...song.audio,
          unrelatedField: "ignored",
        },
      },
    ]),
    list,
  );
});

test("applyStatusPatches replaces audio without mutating songs or patch data", () => {
  const song = {
    _id: "song-1",
    title: "Keep title",
    audio: { status: "downloading", progress: 20, url: "", error: "", errorCode: "" },
  };
  const list = [song];
  const patch = {
    _id: "song-1",
    songId: "youtube_video",
    audio: {
      status: "downloading",
      progress: 35,
      url: "",
      error: "",
      errorCode: "",
    },
  };
  const patched = applyStatusPatches(list, [patch]);

  assert.notEqual(patched, list);
  assert.notEqual(patched[0], song);
  assert.deepEqual(patched[0].audio, patch.audio);
  assert.equal(patched[0].title, "Keep title");
  assert.equal(song.audio.progress, 20);
  assert.equal(patch.audio.progress, 35);
});

test("nextPollDelay applies visible, hidden, and failure backoff delays", () => {
  const cases = [
    [{ failures: 0, hidden: false }, 1500],
    [{ failures: 0, hidden: true }, 6000],
    [{ failures: 1, hidden: false }, 3000],
    [{ failures: 2, hidden: false }, 6000],
    [{ failures: 3, hidden: false }, 12000],
    [{ failures: 4, hidden: false }, 15000],
    [{ failures: 8, hidden: true }, 15000],
  ];

  for (const [options, expected] of cases) {
    assert.equal(nextPollDelay(options), expected);
  }
});
