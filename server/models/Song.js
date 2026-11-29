import mongoose from "mongoose";

const providerSchema = new mongoose.Schema(
  {
    sourceId: { type: String, trim: true, default: "" },
    title: { type: String, trim: true, default: "" },
    artist: { type: String, trim: true, default: "" },
    thumbnail: { type: String, trim: true, default: "" },
    url: { type: String, trim: true, default: "" },
    duration: { type: Number, default: 0 },
    channel: { type: String, trim: true, default: "" },
  },
  { _id: false },
);

const audioSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["pending", "processing", "downloading", "ready", "error"],
      default: "pending",
    },
    url: { type: String, trim: true, default: "" },
    source: { type: String, enum: ["youtube", "spotify"], default: "youtube" },
    sourceId: { type: String, trim: true, default: "" },
    error: { type: String, trim: true, default: "" },
    claimedAt: { type: Date, default: null },
  },
  { _id: false },
);

const songSchema = new mongoose.Schema(
  {
    platform: {
      type: String,
      enum: ["youtube", "spotify"],
      required: true,
      trim: true,
    },
    sourceId: { type: String, required: true, trim: true },

    songId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    audioKey: {
      type: String,
      required: true,
      trim: true,
    },

    normalizedKey: {
      type: String,
      required: true,
      index: true,
      trim: true,
    },

    title: { type: String, trim: true, default: "" },
    url: { type: String, trim: true, default: "" },
    thumbnail: { type: String, trim: true, default: "" },
    duration: { type: Number, default: 0 },

    canonical: {
      title: { type: String, trim: true, default: "" },
      artist: { type: String, trim: true, default: "" },
      duration: { type: Number, default: 0 },
    },

    audio: {
      type: audioSchema,
      default: () => ({}),
    },

    providers: {
      youtube: {
        type: providerSchema,
        default: null,
      },
      spotify: {
        type: providerSchema,
        default: null,
      },
    },

    preferredProvider: {
      type: String,
      enum: ["youtube", "spotify"],
      default: "youtube",
    },
  },
  { timestamps: true },
);

songSchema.index({ platform: 1, sourceId: 1 }, { unique: true });

export default mongoose.model("Song", songSchema);
