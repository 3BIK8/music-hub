import React, { useContext, useState } from "react";
import api from "../../api/axios";
import { convertSpotifyTrack } from "../../api/spotifyApi";
import { PlayerContext } from "../../context/PlayerContext";

export default function SpotifySearch({ onSongSaved }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [loadingId, setLoadingId] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const { addSongOptimistic, updateSong, removeSong, songExists } =
    useContext(PlayerContext);

  const showError = (message) => {
    setError(message);
    setTimeout(() => setError(""), 3000);
  };

  const showNotice = (message) => {
    setNotice(message);
    setTimeout(() => setNotice(""), 3000);
  };

  const search = async () => {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) return;
    setIsSearching(true);
    try {
      const res = await api.get(
        `/spotify/search?q=${encodeURIComponent(trimmedQuery)}`,
      );
      setResults(res.data || []);
    } catch (err) {
      console.error(err);
      showError(err.response?.data?.error || "Search failed");
    } finally {
      setIsSearching(false);
    }
  };

  const addSong = async (track) => {
    if (!track?.id) return;

    const spotifySongId = `spotify_${track.id}`;

    if (songExists(spotifySongId)) {
      showError("Already in queue");
      return;
    }

    if (loadingId === track.id) return;

    setLoadingId(track.id);

    addSongOptimistic({
      songId: spotifySongId,
      platform: "spotify",
      sourceId: track.id,
      canonical: {
        title: track.name,
        artist: track.artist,
        duration: Math.floor((track.duration_ms || 0) / 1000),
      },
      providers: {
        spotify: {
          sourceId: track.id,
          title: track.name,
          artist: track.artist,
          thumbnail: track.image,
          url: track.url,
          duration: Math.floor((track.duration_ms || 0) / 1000),
        },
      },
      preferredProvider: "spotify",
      audio: {
        status: "processing",
        url: "",
        source: "spotify",
      },
      processing: true,
    });

    try {
      const result = await convertSpotifyTrack(track);
      const savedSong = result?.song ?? result;

      if (!savedSong?.songId) {
        throw new Error("Invalid song payload returned from server");
      }

      const isExisting = result?.isExisting ?? savedSong.isExisting;

      const alreadyQueued = songExists(savedSong);
      if (alreadyQueued && savedSong.songId !== spotifySongId) {
        removeSong(spotifySongId);
      } else {
        updateSong(spotifySongId, {
          ...savedSong,
          isExisting,
          processing: false,
        });
        if (!alreadyQueued) onSongSaved?.(savedSong);
      }

      if (isExisting) showNotice("Already in library");
    } catch (err) {
      console.error(err);
      removeSong(spotifySongId);
      showError(err.response?.data?.error || "Failed to add song");
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <div>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search Spotify..."
      />
      <button onClick={search} disabled={isSearching}>
        {isSearching ? "Searching..." : "Search"}
      </button>

      {error && <div className="error-toast">{error}</div>}
      {notice && <div role="status">{notice}</div>}

      <div>
        {results.map((track) => {
          const spotifySongId = `spotify_${track.id}`;
          const alreadyInQueue = songExists(spotifySongId);

          return (
            <div key={track.id}>
              <img src={track.image} width="50" alt="" />
              <span>
                {track.name} - {track.artist}
              </span>

              <button
                onClick={() => addSong(track)}
                disabled={loadingId === track.id || alreadyInQueue}
              >
                {alreadyInQueue
                  ? "Added"
                  : loadingId === track.id
                    ? "Adding..."
                    : "Add"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
