import express from "express";
import { searchTracks } from "../services/spotify.service.js";
import { spotifyToYoutube } from "../services/converter.service.js";
import { searchYoutubeVideoId } from "../services/youtube.service.js";
import { buildSongIdentity } from "../services/songIdentity.service.js";
import {
  claimAudioDownload,
  createOrGetSong,
} from "../services/song.service.js";

const router = express.Router();

const getTrackArtist = (t) =>
  String(t.artist || t?.artists?.[0]?.name || "").trim();

const buildSpotifyTrackUrl = (t) =>
  t?.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`;

const attachMissingSpotifyFields = async (song, spotifyProvider) => {
  let changed = false;
  const existingProvider = song.providers?.spotify;

  if (!existingProvider) {
    song.set("providers.spotify", spotifyProvider);
    changed = true;
  } else {
    for (const [field, value] of Object.entries(spotifyProvider)) {
      const currentValue = existingProvider[field];
      const isMissing =
        currentValue == null || currentValue === "" || currentValue === 0;
      if (isMissing && value != null && value !== "") {
        existingProvider[field] = value;
        changed = true;
      }
    }
  }

  if (changed) await song.save();
};

const createOrGetSpotifySong = async (track) => {
  if (!track?.id || !track?.name) {
    throw new Error("Invalid track");
  }

  const sourceId = String(track.id).trim();
  if (!sourceId || sourceId === "undefined") {
    throw new Error("Invalid Spotify sourceId");
  }

  const artist = getTrackArtist(track);
  const durationSeconds = Math.floor((track.duration_ms || 0) / 1000);
  const videoId = await searchYoutubeVideoId(
    `${track.name} ${artist} audio`,
  );
  if (!videoId) throw new Error("No video found");

  const youtubeUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const identity = buildSongIdentity({
    title: track.name,
    artist,
    duration: durationSeconds,
    source: "spotify",
  });

  const spotifyProvider = {
    sourceId,
    title: track.name,
    artist,
    thumbnail: track.image || "",
    url: buildSpotifyTrackUrl(track),
    duration: durationSeconds,
  };

  const youtubeProvider = {
    sourceId: videoId,
    title: track.name,
    artist,
    thumbnail: track.image || "",
    url: youtubeUrl,
    duration: durationSeconds,
  };

  const { song, isExisting } = await createOrGetSong({
    platform: "youtube",
    sourceId: videoId,
    normalizedKey: identity.normalizedKey,
    title: identity.canonical.title,
    url: youtubeUrl,
    thumbnail: track.image || "",
    duration: identity.canonical.duration,
    canonical: identity.canonical,
    audio: {
      status: "pending",
      url: "",
      source: "youtube",
      sourceId: videoId,
    },
    providers: {
      youtube: youtubeProvider,
      spotify: spotifyProvider,
    },
    preferredProvider: "spotify",
  });

  if (isExisting) {
    await attachMissingSpotifyFields(song, spotifyProvider);
  }

  const claimedSong = await claimAudioDownload(song._id);
  if (!claimedSong) return { song, isExisting };

  try {
    const conversion = await spotifyToYoutube(videoId);
    if (!conversion.audioUrl) {
      throw new Error("No audio URL returned");
    }

    claimedSong.audio.status = "ready";
    claimedSong.audio.url = conversion.audioUrl;
    claimedSong.audio.source = "youtube";
    claimedSong.audio.sourceId = videoId;
    await claimedSong.save();
  } catch (error) {
    claimedSong.audio.status = "error";
    claimedSong.audio.error = error.message;
    await claimedSong.save();
    throw error;
  }

  return { song: claimedSong, isExisting };
};

router.post("/", async (req, res) => {
  try {
    const track = req.body.track || req.body;
    const result = await createOrGetSpotifySong(track);
    return res.json(result);
  } catch (err) {
    console.error("Spotify route error:", err);
    return res.status(500).json({ error: err.message });
  }
});

router.get("/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "Missing query" });

    const tracks = await searchTracks(q);
    return res.json(tracks);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;
