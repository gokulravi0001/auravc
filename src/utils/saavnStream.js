const { PassThrough, Readable } = require('node:stream');
const CryptoJS = require('crypto-js');

const SAAVN_DES_KEY = '38346591';

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function decryptSaavnMediaUrl(encryptedUrl) {
  const key = CryptoJS.enc.Utf8.parse(SAAVN_DES_KEY);
  const decrypted = CryptoJS.DES.decrypt(
    { ciphertext: CryptoJS.enc.Base64.parse(encryptedUrl) },
    key,
    { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 }
  );
  return decrypted.toString(CryptoJS.enc.Utf8).replace(/_96\.mp4$/, '_320.mp4');
}

function cleanTrackSearchQuery(title, author) {
  const cleanedTitle = String(title || '')
    .replace(/\((?:official|lyric|lyrics|audio|video|music video|full video|hd|4k|remaster|remastered)[^)]*\)/gi, '')
    .replace(/\[[^\]]*(?:official|lyric|audio|video|hd|4k)[^\]]*\]/gi, '')
    .replace(/\|.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  const cleanedAuthor =
    author && !/^(unknown|unknown artist|youtube|various artists)$/i.test(author.trim())
      ? author.replace(/\s*-\s*Topic$/i, '').trim()
      : '';

  if (cleanedAuthor && !cleanedTitle.toLowerCase().includes(cleanedAuthor.toLowerCase())) {
    return `${cleanedTitle} ${cleanedAuthor}`.trim();
  }
  return cleanedTitle;
}

function mapSaavnSong(songObj) {
  if (!songObj?.encrypted_media_url) return null;
  const streamUrl = decryptSaavnMediaUrl(songObj.encrypted_media_url);
  if (!streamUrl.startsWith('http')) return null;

  const title = decodeHtmlEntities(songObj.song || songObj.title || 'Unknown Title');
  const rawArtists =
    songObj.primary_artists ||
    songObj.singers ||
    songObj.music ||
    songObj.more_info?.artistMap?.primary_artists?.map((a) => a.name).join(', ') ||
    'Unknown Artist';
  const author = decodeHtmlEntities(rawArtists);
  const durationSec = Number.parseInt(songObj.duration || '0', 10) || 0;
  const thumbnail = songObj.image
    ? songObj.image.replace(/-(?:50x50|150x150)\.jpg$/i, '-500x500.jpg')
    : null;

  return {
    id: songObj.id,
    title,
    author,
    durationSec,
    thumbnail,
    url: songObj.perma_url || `https://www.jiosaavn.com/song/${songObj.id}`,
    streamUrl,
  };
}

/**
 * Searches JioSaavn's catalog and returns clean studio track metadata + 320kbps URLs.
 */
async function searchSaavnTracks(query, limit = 8) {
  if (!query || !query.trim()) return [];

  try {
    const searchUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&cc=in&includeMetaTags=1&n=${limit}&q=${encodeURIComponent(query.trim())}`;
    const res = await fetch(searchUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return [];

    const json = await res.json();
    const results = Array.isArray(json?.results) ? json.results : [];
    return results.map(mapSaavnSong).filter(Boolean);
  } catch (err) {
    console.error('[SaavnSearch Error]', err.message);
    return [];
  }
}

async function fetchSaavnSongById(songId) {
  if (!songId) return null;
  try {
    const url = `https://www.jiosaavn.com/api.php?__call=song.getDetails&cc=in&_marker=0%3F_marker%3D0&_format=json&pids=${encodeURIComponent(songId)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;

    const json = await res.json();
    const songObj = json?.[songId] || json?.songs?.[0];
    return mapSaavnSong(songObj);
  } catch (err) {
    console.error('[SaavnGetById Error]', err.message);
    return null;
  }
}

async function fetchSaavnRecommendations(songId) {
  if (!songId) return [];
  try {
    const url = `https://www.jiosaavn.com/api.php?__call=reco.getreco&_format=json&_marker=0&cc=in&pid=${encodeURIComponent(songId)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return [];

    const json = await res.json();
    const list = Array.isArray(json)
      ? json
      : Array.isArray(json?.[songId])
        ? json[songId]
        : [];
    return list.map(mapSaavnSong).filter(Boolean);
  } catch (err) {
    console.error('[SaavnReco Error]', err.message);
    return [];
  }
}

function normalizeTitleKey(title) {
  return cleanTrackSearchQuery(title, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u0fff]+/g, ' ')
    .trim();
}

/**
 * Resolves a single matching JioSaavn 320kbps MP4 stream for a track title/author.
 */
async function resolveSaavnStream(title, author) {
  const query = cleanTrackSearchQuery(title, author);
  if (!query) return null;

  const tracks = await searchSaavnTracks(query, 3);
  for (const item of tracks) {
    const head = await fetch(item.streamUrl, { method: 'HEAD', signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (head?.ok) {
      return {
        url: item.streamUrl,
        title: item.title,
        durationSec: item.durationSec,
      };
    }
  }
  return null;
}

/**
 * Streams a JioSaavn MP4 URL through a 4MB RAM buffer to avoid FFmpeg HTTP stalls.
 */
async function openSaavnBufferedStream(url) {
  const controller = new AbortController();
  const res = await fetch(url, { signal: controller.signal });
  if (!res.ok || !res.body) {
    throw new Error(`JioSaavn stream HTTP ${res.status}`);
  }

  const bufferStream = new PassThrough({ highWaterMark: 4 * 1024 * 1024 });
  const sourceStream = Readable.fromWeb(res.body);

  sourceStream.on('error', (err) => {
    if (err.name !== 'AbortError') {
      bufferStream.destroy(err);
    }
  });

  bufferStream.on('close', () => {
    controller.abort();
    sourceStream.destroy();
  });

  sourceStream.pipe(bufferStream);
  return bufferStream;
}

module.exports = {
  searchSaavnTracks,
  fetchSaavnSongById,
  fetchSaavnRecommendations,
  normalizeTitleKey,
  resolveSaavnStream,
  openSaavnBufferedStream,
  cleanTrackSearchQuery,
};
