const BRACKET_CONTENT = /\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g;
const YOUTUBE_JUNK_WORDS =
  /\b(official|video|audio|lyrics|lyric|hd|4k|remastered|clip|feat|ft)\b\.?/gi;
const DASH_SPLIT = /\s[-–—]\s/;

export const normalizeText = (s = "") =>
  String(s)
    .normalize("NFC")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const removeYoutubeMetadata = (title = "") =>
  String(title)
    .replace(BRACKET_CONTENT, " ")
    .replace(YOUTUBE_JUNK_WORDS, " ");

export function normalizeYoutubeTitle(rawTitle = "") {
  return normalizeText(removeYoutubeMetadata(rawTitle));
}

export function extractArtistAndTitle(title = "") {
  const cleanedTitle = removeYoutubeMetadata(title);
  const parts = cleanedTitle.split(DASH_SPLIT).map(normalizeText);

  if (parts.length >= 2) {
    return {
      artist: parts[0],
      title: parts.slice(1).join(" ").trim(),
    };
  }

  return {
    artist: "",
    title: normalizeText(cleanedTitle),
  };
}
