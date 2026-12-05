interface CatalogTrack {
  id: number;
  trackName: string;
  artistName: string;
  duration: number;
  instrumental: boolean;
  syncedLyrics: string | null;
  plainLyrics: string | null;
}

export function cleanTrackTitle(value: string) {
  return value.replace(/\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i, "")
    .replace(/[\[(]([^\])]+)[\])]/g, (whole, label: string) =>
      /^(?:(?:official\s+)?(?:music video|video|audio|lyric video|lyrics|visualizer)|hd|hq|4k)$/i.test(label.trim())
        ? "" : whole)
    .replace(/\s+/g, " ").trim();
}

function normalize(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function matchLyrics(title: string, duration: number, tracks: CatalogTrack[]) {
  const query = normalize(cleanTrackTitle(title));
  const candidates = tracks.flatMap((track) => {
    if (!track || track.instrumental || !(track.syncedLyrics?.trim() || track.plainLyrics?.trim()) ||
      typeof track.trackName !== "string" || typeof track.artistName !== "string") return [];
    const song = normalize(cleanTrackTitle(track.trackName));
    const artist = normalize(track.artistName);
    const difference = Math.abs(track.duration - duration);
    if (!Number.isFinite(difference) || difference > 4 || !song) return [];
    if (artist && (query === artist + " " + song || query === song + " " + artist)) {
      return [{ track, difference, artist, exactArtist: true }];
    }
    return query === song ? [{ track, difference, artist, exactArtist: false }] : [];
  });
  const exact = candidates.filter(({ exactArtist }) => exactArtist);
  const pool = exact.length ? exact : candidates;
  if (!pool.length || (!exact.length && new Set(pool.map(({ artist }) => artist)).size > 1)) return null;
  return pool.sort((a, b) =>
    Number(Boolean(b.track.syncedLyrics)) - Number(Boolean(a.track.syncedLyrics)) ||
    a.difference - b.difference)[0].track;
}

export async function lookupLyrics(title: string, duration: number, signal: AbortSignal) {
  const query = cleanTrackTitle(title);
  const url = new URL("https://lrclib.net/api/search");
  url.searchParams.set("q", query);
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw new Error("Lyrics lookup failed");
  const tracks: CatalogTrack[] = await response.json();
  return matchLyrics(title, duration, tracks);
}
