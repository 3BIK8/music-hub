import mongoose from "mongoose";

const jobSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ["acquire_audio"],
      required: true,
    },
    songId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Song",
      required: true,
    },
    payload: {
      videoId: { type: String, required: true, trim: true },
    },
    status: {
      type: String,
      enum: ["queued", "running", "done", "failed"],
      default: "queued",
      required: true,
    },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 3 },
    runAfter: { type: Date, default: Date.now },
    leaseExpiresAt: { type: Date, default: null },
    claimedBy: { type: String, default: "" },
    lastError: {
      code: { type: String, default: "" },
      message: { type: String, default: "" },
    },
    finishedAt: { type: Date, default: null },
    activeKey: { type: String },
  },
  { timestamps: true },
);

jobSchema.index({ activeKey: 1 }, { unique: true, sparse: true });

export default mongoose.model("Job", jobSchema);
