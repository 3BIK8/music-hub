import React from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { getAudioView } from "../../utils/songStatus.mjs";

export default function SongItem({
  song,
  isDragging,
  justDragged,
  onPlay,
  isSearchResult = false,
  onAddToPlaylist,
  onAddToQueue,
  onPlayNow,
  dragOverlay = false,
  onDelete,
  onRetry,
}) {
  const dragId = String(
    song?.audioKey || song?.normalizedKey || song?._id || song?.songId || "",
  ).trim();

  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({
      id: dragId || song.songId || "drag-id",
      disabled: dragOverlay || isSearchResult || !dragId,
    });

  if (!song) return null;

  const providerMeta =
    song.providers?.[song.preferredProvider] ||
    song.providers?.spotify ||
    song.providers?.youtube ||
    {};

  const title =
    providerMeta.title || song.canonical?.title || song.title || "Unknown";
  const artist = providerMeta.artist || song.canonical?.artist || "";
  const thumbnail =
    providerMeta.thumbnail || providerMeta.image || song.thumbnail || "";
  const audioView = getAudioView(song);

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const handleDragStart = (e) => {
    try {
      e.dataTransfer.effectAllowed = "copy";
      e.dataTransfer.setData("application/json", JSON.stringify(song));
    } catch (err) {
      // ignore
    }
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="songlist-card"
      draggable={isSearchResult}
      aria-disabled={!audioView.canPlay}
      onDragStart={isSearchResult ? handleDragStart : undefined}
      onClick={() => {
        if (isDragging || justDragged) return;
        if (!audioView.canPlay) return;
        onPlay?.();
      }}
    >
      {!isSearchResult && !dragOverlay && (
        <div className="songlist-drag-indicator">⋮⋮</div>
      )}

      <div className="songlist-image-wrapper">
        <img
          src={thumbnail}
          alt={title + " thumbnail"}
          className="songlist-img"
        />
        {audioView.state === "waiting" && (
          <>
            <span className="songlist-processing">{audioView.label}</span>
            <div className="songlist-status-shimmer" aria-hidden="true" />
          </>
        )}
        {["downloading", "saving"].includes(audioView.state) && (
          <>
            <div
              className={`songlist-status-progress songlist-status-${audioView.state}`}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={audioView.percent}
              aria-label={audioView.label}
            >
              <span style={{ width: `${audioView.percent}%` }} />
            </div>
            <span className="songlist-processing">{audioView.label}</span>
          </>
        )}
        {audioView.state === "error" && (
          <div className="songlist-status-error-overlay" aria-hidden="true" />
        )}
        {song.isExisting && (
          <span className="songlist-duplicate">Already in library</span>
        )}
      </div>

      <div className="songlist-card-footer">
        <div className="songlist-title">{title}</div>
        {artist && <div className="songlist-artist">{artist}</div>}
        {audioView.state === "error" && (
          <div className="songlist-error-row">
            <span
              className="songlist-error-text"
              title={audioView.errorText}
            >
              {audioView.errorText}
            </span>
            <button
              type="button"
              className="songlist-retry-btn"
              onClick={(event) => {
                event.stopPropagation();
                onRetry?.(song);
              }}
            >
              Retry
            </button>
          </div>
        )}

        <div className="songlist-actions-row">
          <button
            aria-label={`Drag handle for ${title}`}
            className="drag-handle"
            {...attributes}
            {...listeners}
          >
            ☰
          </button>

          {isSearchResult ? (
            <>
              <button
                aria-label={`Add ${title} to queue`}
                className="song-action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onAddToQueue?.(song);
                }}
              >
                ▶
              </button>

              <button
                aria-label={`Play ${title} now`}
                className="song-action-btn"
                disabled={!audioView.canPlay}
                aria-disabled={!audioView.canPlay}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!audioView.canPlay) return;
                  onPlayNow?.(song);
                }}
              >
                ⏵
              </button>
            </>
          ) : null}

          <button
            aria-label={`Add ${title} to playlist`}
            className="song-action-btn"
            onClick={(e) => {
              e.stopPropagation();
              onAddToPlaylist?.(song);
            }}
          >
            +
          </button>

          <button
            aria-label={`Delete ${title}`}
            className="song-action-btn danger"
            onClick={(e) => {
              e.stopPropagation();
              onDelete?.(song);
            }}
          >
            🗑
          </button>
        </div>
      </div>
    </div>
  );
}
