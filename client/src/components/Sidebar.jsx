import PlaylistList from "./playlists/PlaylistList";
import SpotifySearch from "./spotify/SpotifySearch";

const Sidebar = ({ selectedPlaylistId, onSelectPlaylist, onSongSaved }) => {
  return (
    <div className="sidebar-left">
      <PlaylistList
        onSelectPlaylist={onSelectPlaylist}
        selectedPlaylistId={selectedPlaylistId}
      />
      <SpotifySearch onSongSaved={onSongSaved} />
    </div>
  );
};

export default Sidebar;
