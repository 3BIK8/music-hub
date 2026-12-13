import Song from "../models/Song.js";

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

export async function getSongStatuses(ids, SongModel = Song) {
  const requestedIds = Array.isArray(ids) ? ids : String(ids || "").split(",");
  const validIds = [];
  const seen = new Set();

  for (const value of requestedIds) {
    const id = String(value || "").trim();
    if (!OBJECT_ID_PATTERN.test(id) || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    validIds.push(id);
    if (validIds.length === 100) break;
  }

  if (!validIds.length) return [];

  return SongModel.find({ _id: { $in: validIds } })
    .select("songId audio")
    .lean();
}
