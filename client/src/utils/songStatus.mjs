export const ACTIVE_STATUSES = [
  "queued",
  "downloading",
  "uploading",
  "processing",
  "pending",
];

const activeStatuses = new Set(ACTIVE_STATUSES);
const comparedAudioFields = ["status", "progress", "url", "error", "errorCode"];

export function getAudioView(song) {
  const audio = song?.audio || {};
  const status = audio.status;

  if (status === "ready" && String(audio.url || "").trim()) {
    return {
      state: "ready",
      label: "",
      percent: null,
      canPlay: true,
      canRetry: false,
      errorText: "",
    };
  }

  if (status === "downloading") {
    const rawProgress = Number(audio.progress) || 0;
    const percent = Math.max(0, Math.min(99, Math.floor(rawProgress)));
    return {
      state: "downloading",
      label: `${percent}%`,
      percent,
      canPlay: false,
      canRetry: false,
      errorText: "",
    };
  }

  if (status === "uploading") {
    return {
      state: "saving",
      label: "Saving…",
      percent: 100,
      canPlay: false,
      canRetry: false,
      errorText: "",
    };
  }

  if (status === "error") {
    const errorText = String(audio.error || "").trim().slice(0, 140);
    return {
      state: "error",
      label: "Download failed",
      percent: null,
      canPlay: false,
      canRetry: true,
      errorText: errorText || "Download failed",
    };
  }

  return {
    state: "waiting",
    label: "Waiting…",
    percent: null,
    canPlay: false,
    canRetry: false,
    errorText: "",
  };
}

export function getActiveSongIds(songs = [], queue = []) {
  const ids = new Set();
  for (const song of [...songs, ...queue]) {
    if (!activeStatuses.has(song?.audio?.status) || song?._id == null) continue;
    const id = String(song._id).trim();
    if (id) ids.add(id);
  }
  return [...ids];
}

export function applyStatusPatches(list = [], patches = []) {
  if (!list.length || !patches.length) return list;

  const patchesById = new Map(
    patches
      .filter((patch) => patch?._id != null)
      .map((patch) => [String(patch._id), patch]),
  );
  if (!patchesById.size) return list;

  let changed = false;
  const nextList = list.map((song) => {
    const patch = song?._id == null ? null : patchesById.get(String(song._id));
    if (!patch) return song;

    const currentAudio = song.audio || {};
    const nextAudio = patch.audio || {};
    const audioChanged = comparedAudioFields.some(
      (field) => currentAudio[field] !== nextAudio[field],
    );
    if (!audioChanged) return song;

    changed = true;
    return { ...song, audio: patch.audio };
  });

  return changed ? nextList : list;
}

export function nextPollDelay({ failures = 0, hidden = false } = {}) {
  const failureCount = Math.max(0, Math.floor(Number(failures) || 0));
  if (failureCount > 0) {
    return [3000, 6000, 12000, 15000][Math.min(failureCount - 1, 3)];
  }
  return hidden ? 6000 : 1500;
}
