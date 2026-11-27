import { extractAndUploadAudio } from "./audio.service.js";
import Song from "../models/Song.js";

const cache = new Map();

export async function spotifyToYoutube(videoId) {
  if (!videoId) throw new Error("Missing YouTube video ID");

  const existingSong = await Song.findOne({
    platform: "youtube",
    sourceId: videoId,
  });

  if (existingSong?.audio?.url) {
    const result = {
      youtubeId: videoId,
      audioUrl: existingSong.audio.url,
    };

    cache.set(videoId, result);
    return result;
  }

  if (cache.has(videoId)) return cache.get(videoId);

  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const audioUrl = await extractAndUploadAudio(url);

  const result = {
    youtubeId: videoId,
    audioUrl,
  };

  cache.set(videoId, result);
  return result;
}
