import { useEffect, useRef } from "react";
import api from "../api/axios";
import {
  getActiveSongIds,
  nextPollDelay,
} from "../utils/songStatus.mjs";

const STATUS_CHUNK_SIZE = 100;

export default function useSongStatusPolling({
  songs,
  queue,
  onLibraryPatches,
  onQueuePatches,
}) {
  const latest = useRef({});
  const loop = useRef({ wake: null, stop: null });
  latest.current = { songs, queue, onLibraryPatches, onQueuePatches };

  const activeKey = getActiveSongIds(songs, queue).join(",");

  useEffect(() => {
    let stopped = false;
    let timer = null;
    let controller = null;
    let failures = 0;

    const activeIds = () =>
      getActiveSongIds(latest.current.songs, latest.current.queue);

    const schedule = () => {
      if (stopped || timer !== null || controller !== null) return;
      timer = setTimeout(
        run,
        nextPollDelay({
          failures,
          hidden: Boolean(document.hidden),
        }),
      );
    };

    const stop = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      controller?.abort();
    };

    const run = async () => {
      timer = null;
      if (stopped || controller !== null) return;

      const ids = activeIds();
      if (!ids.length) return;

      const requestController = new AbortController();
      controller = requestController;
      try {
        const patches = [];
        for (let offset = 0; offset < ids.length; offset += STATUS_CHUNK_SIZE) {
          const chunk = ids.slice(offset, offset + STATUS_CHUNK_SIZE);
          const response = await api.get("/songs/status", {
            params: { ids: chunk.join(",") },
            signal: requestController.signal,
          });
          patches.push(...(Array.isArray(response.data) ? response.data : []));
        }

        if (stopped) return;
        failures = 0;
        latest.current.onLibraryPatches?.(patches);
        latest.current.onQueuePatches?.(patches);
      } catch (error) {
        if (
          !stopped &&
          error.name !== "CanceledError" &&
          error.name !== "AbortError"
        ) {
          failures += 1;
          console.error("Failed to refresh song audio status:", error);
        }
      } finally {
        if (controller === requestController) controller = null;
        if (!stopped && activeIds().length) schedule();
      }
    };

    const handleVisibilityChange = () => {
      if (timer === null || controller !== null || stopped) return;
      clearTimeout(timer);
      timer = null;
      schedule();
    };

    loop.current = {
      wake: () => {
        if (!activeIds().length || controller !== null) return;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        void run();
      },
      stop,
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    if (activeIds().length) void run();

    return () => {
      stopped = true;
      stop();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      loop.current = { wake: null, stop: null };
    };
  }, []);

  useEffect(() => {
    if (activeKey) loop.current.wake?.();
    else loop.current.stop?.();
  }, [activeKey]);
}
