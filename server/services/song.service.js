import Song from "../models/Song.js";

export async function createOrGetSong(data, model = Song) {
  const { platform, sourceId } = data;
  if (!platform || !sourceId) {
    throw new Error("Song platform and sourceId are required");
  }

  const identity = { platform, sourceId };
  const songId = `${platform}_${sourceId}`;
  try {
    const result = await model.findOneAndUpdate(
      identity,
      {
        $setOnInsert: {
          ...data,
          songId,
          audioKey: songId,
        },
      },
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
        includeResultMetadata: true,
      },
    );

    if (!result.value) {
      throw new Error("Song upsert returned no document");
    }

    return {
      song: result.value,
      isExisting: Boolean(result.lastErrorObject?.updatedExisting),
    };
  } catch (error) {
    if (error?.code !== 11000) throw error;

    const concurrent = await model.findOne(identity);
    if (concurrent) return { song: concurrent, isExisting: true };
    throw error;
  }
}

export async function claimAudioDownload(songId, model = Song) {
  return model.findOneAndUpdate(
    {
      _id: songId,
      "audio.status": { $in: ["error", "pending", null] },
    },
    {
      $set: {
        "audio.status": "downloading",
        "audio.error": "",
      },
    },
    { new: true },
  );
}
