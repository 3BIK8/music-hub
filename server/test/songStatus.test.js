import assert from "node:assert/strict";
import test from "node:test";
import { getSongStatuses } from "../services/songStatus.service.js";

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
