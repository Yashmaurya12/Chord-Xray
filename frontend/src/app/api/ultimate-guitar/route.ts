import { NextResponse } from "next/server";

export async function POST(request: Request) {
  try {
    const input = await request.json();
    let url = input.url;
    if (!url && typeof input.title === "string") {
      const clean = (value: string) => value.toLowerCase().replace(/\b(official|music video|lyrics|audio|video)\b/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      const title = clean(input.title.slice(0, 200));
      if (!title) throw new Error("No track title available.");
      const search = await fetch("https://www.ultimate-guitar.com/search.php?search_type=title&value=" + encodeURIComponent(title), {signal: AbortSignal.timeout(10000)});
      if (!search.ok) throw new Error("Ultimate Guitar search is unavailable.");
      const attribute = (await search.text()).match(/data-content="([^"]+)"/)?.[1];
      const data = JSON.parse((attribute || "{}").replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, "&"));
      type Hit = {song_name: string; artist_name: string; votes: number; type: string; tab_url: string};
      const hits: Hit[] = data?.store?.page?.data?.results || [];
      const matching = hits.filter(hit => hit.type === "Chords" && hit.song_name && hit.artist_name &&
        [hit.artist_name + " " + hit.song_name, hit.song_name + " " + hit.artist_name].some(name => clean(name) === title));
      url = matching.sort((a,b) => Number(b.votes || 0) - Number(a.votes || 0))[0]?.tab_url;
      if (!url) throw new Error("No matching artist and song could be confirmed.");
    }
    const target = new URL(url);
    if (target.protocol !== "https:" || target.hostname !== "tabs.ultimate-guitar.com" ||
        !target.pathname.startsWith("/tab/") || target.username || target.password || target.port) {
      return NextResponse.json({ error: "Enter an HTTPS Ultimate Guitar chart URL." }, { status: 400 });
    }
    const response = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(12000),
      headers: { "User-Agent": "ChordXRay/1.0" } });
    if (!response.ok) throw new Error("Ultimate Guitar could not provide this chart. Paste its chord text below.");
    const html = await response.text();
    if (html.length > 4000000) throw new Error("Chart page is too large.");
    const attribute = html.match(/data-content="([^"]+)"/)?.[1];
    const decoded = attribute?.replace(/&quot;/g, '"').replace(/&#039;/g, "'")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const data = decoded ? JSON.parse(decoded) : null;
    const view = data?.store?.page?.data;
    const content = view?.tab_view?.wiki_tab?.content;
    if (typeof content !== "string") throw new Error("Chart unavailable. Paste the chart's chord text below.");
    return NextResponse.json({ content, url: target.href, capo: Number(view?.tab_view?.meta?.capo) || 0 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to load chart." }, { status: 422 });
  }
}
