import express from "express";
import Song from "../models/Song.js";
import {
  fetchYoutubeVideo,
  getYoutubeId,
} from "../services/youtube.service.js";
import { buildSongIdentity } from "../services/songIdentity.service.js";
import { createOrGetSong } from "../services/song.service.js";
import { enqueueAcquireAudio } from "../services/job.service.js";
import { deleteSongFromLibrary } from "../services/songDeletion.service.js";
import { getSongStatuses } from "../services/songStatus.service.js";

const router = express.Router();

const parseYoutubeDuration = (iso) => {
  if (!iso) return 0;

  const match = String(iso).match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);

  const h = Number(match?.[1] || 0);
  const m = Number(match?.[2] || 0);
  const s = Number(match?.[3] || 0);

  return h * 3600 + m * 60 + s;
};

router.get("/status", async (req, res) => {
  try {
    const statuses = await getSongStatuses(req.query.ids);
    return res.json(statuses);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get("/", async (req, res) => {
  try {
    const songs = await Song.find().sort({ createdAt: -1 });
    return res.json(songs);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const url = String(req.body.url || "").trim();
    if (!url) {
      return res.status(400).json({ error: "Missing YouTube URL" });
    }

    const video = await fetchYoutubeVideo(url);
    if (!video) {
      return res.status(400).json({ error: "Video not found" });
    }

    const sourceId = video.videoId || getYoutubeId(url);
    if (!sourceId) {
      return res
        .status(400)
        .json({ error: "Could not determine YouTube video ID" });
    }

    const durationSeconds = parseYoutubeDuration(video.duration);

    const identity = buildSongIdentity({
      title: video.title,
      artist: video.channelTitle,
      duration: durationSeconds,
      source: "youtube",
    });

    const youtubeProvider = {
      sourceId,
      title: video.title,
      artist: video.channelTitle,
      thumbnail: video.thumbnail,
      url: video.url,
      duration: durationSeconds,
      channel: video.channelTitle,
    };

    const result = await createOrGetSong({
      platform: "youtube",
      sourceId,
      normalizedKey: identity.normalizedKey,
      title: identity.canonical.title,
      url: video.url,
      thumbnail: video.thumbnail,
      duration: identity.canonical.duration,
      canonical: identity.canonical,
      audio: {
        status: "pending",
        url: "",
        source: "youtube",
        sourceId,
      },
      providers: {
        youtube: youtubeProvider,
        spotify: null,
      },
      preferredProvider: "youtube",
    });
    const { song, isExisting } = result;

    if (isExisting && !song.providers?.youtube?.sourceId) {
      song.set("providers.youtube", youtubeProvider);
      await song.save();
    }

    await enqueueAcquireAudio(song);

    return res.json({ song, isExisting });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: err.message });
  }
});

router.post("/:id/retry-audio", async (req, res) => {
  try {
    const song = await Song.findById(req.params.id);
    if (!song) return res.status(404).json({ error: "Song not found" });

    if (
      ["ready", "queued", "downloading", "uploading"].includes(
        song.audio?.status,
      )
    ) {
      return res.status(409).json({
        error: `Audio cannot be retried while status is ${song.audio.status}`,
      });
    }

    await enqueueAcquireAudio(song);
    return res.json({ song });
  } catch (err) {
    console.error("Audio retry route error:", err);
    return res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    const deleted = await deleteSongFromLibrary(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: "Not found" });
    }

    return res.json({ msg: "deleted" });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete("/cleanup/invalid", async (req, res) => {
  try {
    const result = await Song.deleteMany({
      $or: [
        { audioKey: "" },
        { normalizedKey: "" },
        { canonical: { $exists: false } },
      ],
    });

    return res.json({
      msg: "cleanup done",
      deleted: result.deletedCount,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;
