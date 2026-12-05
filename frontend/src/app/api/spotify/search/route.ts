import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

type SpotifyTrack = {
  id: string;
  name: string;
  artists: { name: string }[];
  album?: { name: string; images?: { url: string }[] };
};

let cachedToken: { value: string; expires: number } | undefined;
let tokenRequest: Promise<string> | undefined;
let retryAfter = 0;

class SpotifyError extends Error {
  constructor(readonly status: number, readonly response?: Response) {
    super("Spotify request failed");
  }
}

async function getToken(id: string, secret: string): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now()) return cachedToken.value;
  tokenRequest ??= (async () => {
    const response = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(id + ":" + secret).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!response.ok) throw new SpotifyError(response.status, response);
    const data: { access_token: string; expires_in: number } = await response.json();
    cachedToken = { value: data.access_token, expires: Date.now() + Math.max(0, data.expires_in - 30) * 1000 };
    return data.access_token;
  })().finally(() => { tokenRequest = undefined; });
  return tokenRequest;
}

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (query.length < 2 || query.length > 120) {
    return NextResponse.json({ message: "Enter 2 to 120 characters." }, { status: 400 });
  }

  const id = process.env.SPOTIFY_CLIENT_ID;
  const secret = process.env.SPOTIFY_CLIENT_SECRET;
  if (!id || !secret) return NextResponse.json({ configured: false, tracks: [] });

  function rateLimited() {
    const seconds = Math.max(1, Math.ceil((retryAfter - Date.now()) / 1000));
    return NextResponse.json({ message: "Spotify search is busy. Try again shortly." }, {
      status: 429, headers: { "Retry-After": String(seconds) },
    });
  }

  if (retryAfter > Date.now()) return rateLimited();
  const url = new URL("https://api.spotify.com/v1/search");
  url.search = new URLSearchParams({ q: query, type: "track", limit: "8" }).toString();
  const market = process.env.SPOTIFY_MARKET || "IN";
  if (market && /^[A-Z]{2}$/.test(market)) url.searchParams.set("market", market);

  async function search(token: string) {
    return fetch(url, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  }

  try {
    const token = await getToken(id, secret);
    let response = await search(token);
    if (response.status === 401) {
      if (cachedToken?.value === token) cachedToken = undefined;
      response = await search(await getToken(id, secret));
    }
    if (!response.ok) throw new SpotifyError(response.status, response);

    const data: { tracks?: { items: (SpotifyTrack | null)[] } } = await response.json();
    const tracks = (data.tracks?.items ?? []).flatMap((track) => {
      if (!track || !/^[a-zA-Z0-9]{22}$/.test(track.id)) return [];
      const image = track.album?.images?.at(-1)?.url;
      return [{
        id: track.id,
        name: track.name,
        artist: track.artists.map((artist) => artist.name).join(", "),
        album: track.album?.name ?? "",
        image: image?.startsWith("https://i.scdn.co/") ? image : undefined,
        url: "https://open.spotify.com/track/" + track.id,
      }];
    });
    return NextResponse.json({ configured: true, tracks }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SpotifyError && error.status === 429) {
      const seconds = Number(error.response?.headers.get("Retry-After"));
      retryAfter = Date.now() + (seconds > 0 ? seconds : 30) * 1000;
      return rateLimited();
    }
    return NextResponse.json({ message: "Spotify search is unavailable. You can still search saved sessions." }, { status: 502 });
  }
}

