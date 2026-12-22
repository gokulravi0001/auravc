const { QueryType } = require('discord-player');

const SPOTIFY_URL_REGEX = /^https?:\/\/(?:open\.spotify\.com|spotify\.link)\//i;
const SPOTIFY_ENTITY_REGEX = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist)\/([a-zA-Z0-9]+)/i;
const YOUTUBE_URL_REGEX = /^https?:\/\/(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)\//i;

function normalizeYouTubeUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.replace(/^(?:www|m|music)\./i, '').toLowerCase();
    const listId = parsed.searchParams.get('list');
    let videoId = parsed.searchParams.get('v');

    if (host === 'youtu.be') {
      videoId = parsed.pathname.split('/').filter(Boolean)[0] || videoId;
    } else if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/live/')) {
      videoId = parsed.pathname.split('/').filter(Boolean)[1] || videoId;
    }

    if (videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
      return listId
        ? `https://www.youtube.com/watch?v=${videoId}&list=${encodeURIComponent(listId)}`
        : `https://www.youtube.com/watch?v=${videoId}`;
    }

    if (listId && parsed.pathname.includes('/playlist')) {
      return `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`;
    }
  } catch {
    // Fall back to original string if URL parsing fails
  }
  return rawUrl.trim();
}

/**
 * Resolves spotify.link short URLs and strips tracking parameters from open.spotify.com URLs.
 */
async function normalizeSpotifyUrl(rawUrl) {
  let target = rawUrl.trim();

  if (/^https?:\/\/spotify\.link\//i.test(target)) {
    try {
      const resp = await fetch(target, { method: 'HEAD', redirect: 'follow' });
      if (resp.url) target = resp.url;
    } catch {
      // Keep original if redirect lookup fails
    }
  }

  const match = target.match(SPOTIFY_ENTITY_REGEX);
  if (match) {
    return `https://open.spotify.com/${match[1].toLowerCase()}/${match[2]}`;
  }

  return target;
}

/**
 * Extracts "Track Title Artist" from Spotify's embed page or oEmbed endpoint
 * when SpotifyExtractor fails on datacenter IPs.
 */
async function fetchSpotifyFallbackSearch(cleanUrl) {
  const match = cleanUrl.match(SPOTIFY_ENTITY_REGEX);
  if (!match) return null;

  const [, kind, id] = match;

  if (kind.toLowerCase() === 'track') {
    try {
      const embedUrl = `https://open.spotify.com/embed/track/${id}`;
      const html = await (await fetch(embedUrl)).text();
      const nextMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
      if (nextMatch) {
        const parsed = JSON.parse(nextMatch[1]);
        const entity = parsed?.props?.pageProps?.state?.data?.entity;
        const title = entity?.name || entity?.title;
        const artist = entity?.artists?.[0]?.name;
        if (title) {
          return artist ? `${title} ${artist}` : title;
        }
      }
    } catch {
      // Fall through to oEmbed
    }
  }

  try {
    const oembedRes = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(cleanUrl)}`);
    if (oembedRes.ok) {
      const data = await oembedRes.json();
      if (data?.title) return data.title;
    }
  } catch {
    // Ignore
  }

  return null;
}

/**
 * Ensures Spotify links never fall back to searching the raw URL string on SoundCloud
 * (which matches bogus 0:00 tracks). Returns a clean SearchResult or search string.
 */
async function resolvePlayableInput(player, rawQuery, requestedBy) {
  const trimmed = rawQuery.trim();
  if (YOUTUBE_URL_REGEX.test(trimmed)) {
    return normalizeYouTubeUrl(trimmed);
  }
  if (!SPOTIFY_URL_REGEX.test(trimmed)) {
    return trimmed;
  }

  const cleanUrl = await normalizeSpotifyUrl(trimmed);
  const directRes = await player.search(cleanUrl, { requestedBy }).catch(() => null);

  if (directRes?.tracks?.length > 0 && directRes.tracks[0].source === 'spotify') {
    return directRes;
  }

  const fallbackText = await fetchSpotifyFallbackSearch(cleanUrl);
  if (fallbackText) {
    console.log(`[SpotifyFallback] Resolved "${cleanUrl}" -> "${fallbackText}"`);
    return fallbackText;
  }

  throw new Error('Could not read metadata from that Spotify link.');
}

module.exports = {
  resolvePlayableInput,
  normalizeSpotifyUrl,
  fetchSpotifyFallbackSearch,
};
