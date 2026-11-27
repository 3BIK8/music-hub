import assert from "node:assert/strict";
import test from "node:test";
import { buildSongIdentity } from "../services/songIdentity.service.js";
import {
  extractArtistAndTitle,
  normalizeText,
} from "../utils/normalizeYoutubeTitle.js";

test("buildSongIdentity returns the same result for the same input", () => {
  const input = {
    title: "Artist - Song (Official Audio)",
    artist: "Channel Name",
    duration: 214,
    source: "youtube",
  };

  assert.deepEqual(buildSongIdentity(input), buildSongIdentity(input));
});

test("buildSongIdentity distinguishes a different artist", () => {
  const input = { title: "Same Song", artist: "Artist A", duration: 200 };
  const differentArtist = { ...input, artist: "Artist B" };

  assert.notEqual(
    buildSongIdentity(input).normalizedKey,
    buildSongIdentity(differentArtist).normalizedKey,
  );
});

test("buildSongIdentity distinguishes a different title", () => {
  const input = { title: "Song A", artist: "Same Artist", duration: 200 };
  const differentTitle = { ...input, title: "Song B" };

  assert.notEqual(
    buildSongIdentity(input).normalizedKey,
    buildSongIdentity(differentTitle).normalizedKey,
  );
});

test("different Arabic titles produce different normalized keys", () => {
  const first = buildSongIdentity({
    title: "أغنية حب",
    artist: "محمد",
    source: "spotify",
  });
  const second = buildSongIdentity({
    title: "ليلة جميلة",
    artist: "محمد",
    source: "spotify",
  });

  assert.notEqual(first.normalizedKey, second.normalizedKey);
});

test("Latin accents are folded to ASCII", () => {
  assert.equal(normalizeText("Étienne Daho"), "etienne daho");
  assert.equal(normalizeText("Beyoncé"), "beyonce");
});

test("YouTube title splits on a spaced en dash after removing bracket content", () => {
  const identity = buildSongIdentity({
    title: "Adele – Hello (Official Music Video)",
    source: "youtube",
  });

  assert.equal(identity.canonical.artist, "adele");
  assert.equal(identity.canonical.title, "hello");
});

test("a hyphen inside an artist name does not split it", () => {
  const parsed = extractArtistAndTitle("Jay-Z - Song");

  assert.equal(parsed.artist, "jay z");
  assert.equal(parsed.title, "song");
});

test("Spotify title words are preserved in the normalized key", () => {
  const identity = buildSongIdentity({
    title: "Music",
    artist: "Madonna",
    source: "spotify",
  });

  assert.equal(identity.normalizedKey, "madonna music");
});

test("ISO and millisecond durations normalize to the same seconds", () => {
  const fromIso = buildSongIdentity({
    title: "Song",
    duration: "PT4M55S",
    source: "spotify",
  });
  const fromMilliseconds = buildSongIdentity({
    title: "Song",
    duration: 295000,
    source: "spotify",
  });

  assert.equal(fromIso.canonical.duration, 295);
  assert.equal(fromMilliseconds.canonical.duration, 295);
});

test("duration does not participate in the normalized hint key", () => {
  const first = buildSongIdentity({
    title: "Song",
    artist: "Artist",
    duration: 120,
    source: "spotify",
  });
  const second = buildSongIdentity({
    title: "Song",
    artist: "Artist",
    duration: 240,
    source: "spotify",
  });

  assert.equal(first.normalizedKey, second.normalizedKey);
  assert.notEqual(first.canonical.duration, second.canonical.duration);
});

test("Japanese dakuten remains significant", () => {
  const voiced = buildSongIdentity({ title: "がい", source: "spotify" });
  const unvoiced = buildSongIdentity({ title: "かい", source: "spotify" });

  assert.notEqual(voiced.normalizedKey, unvoiced.normalizedKey);
});

test("Hindi vowel signs remain significant", () => {
  const withVowel = buildSongIdentity({ title: "कि", source: "spotify" });
  const withoutVowel = buildSongIdentity({ title: "क", source: "spotify" });

  assert.notEqual(withVowel.normalizedKey, withoutVowel.normalizedKey);
});
