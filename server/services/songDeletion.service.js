import Song from "../models/Song.js";
import Playlist from "../models/Playlist.js";
import { destroyAudioAsset } from "./audio.service.js";

export async function deleteSongFromLibrary(songId, dependencies = {}) {
  const {
    SongModel = Song,
    PlaylistModel = Playlist,
    destroyAsset = destroyAudioAsset,
    logger = console,
  } = dependencies;
  const deleted = await SongModel.findByIdAndDelete(songId);
  if (!deleted) return null;

  await PlaylistModel.updateMany(
    { songs: songId },
    { $pull: { songs: songId } },
  );

  if (deleted.audio?.publicId) {
    try {
      await destroyAsset(deleted.audio.publicId);
    } catch (error) {
      logger.error(
        `Failed to delete Cloudinary audio asset ${deleted.audio.publicId}:`,
        error,
      );
    }
  }

  return deleted;
}
