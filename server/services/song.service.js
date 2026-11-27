import Song from "../models/Song.js";

export async function createOrGetSong(data, model = Song) {
  const { platform, sourceId } = data;
  if (!platform || !sourceId) {
    throw new Error("Song platform and sourceId are required");
  }

  const identity = { platform, sourceId };
  const existing = await model.findOne(identity);
  if (existing) return { song: existing, isExisting: true };

  const songId = `${platform}_${sourceId}`;
  try {
    const song = await model.create({
      ...data,
      songId,
      audioKey: songId,
    });
    return { song, isExisting: false };
  } catch (error) {
    if (error?.code !== 11000) throw error;

    const concurrent = await model.findOne(identity);
    if (concurrent) return { song: concurrent, isExisting: true };
    throw error;
  }
}
