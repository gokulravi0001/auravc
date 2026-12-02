const { PassThrough, Readable } = require('node:stream');
const CryptoJS = require('crypto-js');

const SAAVN_DES_KEY = '38346591';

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
    author && !/^(unknown|youtube|various artists)$/i.test(author.trim())
      ? author.replace(/\s*-\s*Topic$/i, '').trim()
      : '';

  if (cleanedAuthor && !cleanedTitle.toLowerCase().includes(cleanedAuthor.toLowerCase())) {
    return `${cleanedTitle} ${cleanedAuthor}`.trim();
  }
  return cleanedTitle;
}

/**
 * Searches JioSaavn and returns a direct 320kbps MP4 audio URL if found.
 */
async function resolveSaavnStream(title, author) {
  const query = cleanTrackSearchQuery(title, author);
  if (!query) return null;

  try {
    const searchUrl = `https://www.jiosaavn.com/api.php?__call=autocomplete.get&_format=json&_marker=0&cc=in&includeMetaTags=1&query=${encodeURIComponent(query)}`;
    const searchRes = await fetch(searchUrl, { signal: AbortSignal.timeout(5000) });
    if (!searchRes.ok) return null;

    const searchJson = await searchRes.json();
    const candidates = searchJson?.songs?.data;
    if (!Array.isArray(candidates) || candidates.length === 0) return null;

    const songId = candidates[0]?.id;
    if (!songId) return null;

    const detailsUrl = `https://www.jiosaavn.com/api.php?__call=song.getDetails&cc=in&_marker=0%3F_marker%3D0&_format=json&pids=${encodeURIComponent(songId)}`;
    const detailsRes = await fetch(detailsUrl, { signal: AbortSignal.timeout(5000) });
    if (!detailsRes.ok) return null;

    const detailsJson = await detailsRes.json();
    const songObj = detailsJson?.[songId] || detailsJson?.songs?.[0];
    if (!songObj?.encrypted_media_url) return null;

    const streamUrl = decryptSaavnMediaUrl(songObj.encrypted_media_url);
    if (!streamUrl.startsWith('http')) return null;

    const head = await fetch(streamUrl, { method: 'HEAD', signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (!head?.ok) return null;

    return {
      url: streamUrl,
      title: songObj.song || candidates[0].title,
      durationSec: Number.parseInt(songObj.duration || '0', 10) || 0,
    };
  } catch (err) {
    console.error('[SaavnResolver Error]', err.message);
    return null;
  }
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
  resolveSaavnStream,
  openSaavnBufferedStream,
  cleanTrackSearchQuery,
};
