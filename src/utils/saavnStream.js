const { PassThrough, Readable } = require('node:stream');
const { spawn } = require('node:child_process');
const ffmpegPath = require('ffmpeg-static');
const { StreamType } = require('discord-player');
const CryptoJS = require('crypto-js');

const SAAVN_DES_KEY = '38346591';
const WORKING_URL_CACHE = new Map();
const URL_CACHE_TTL_MS = 15 * 60_000;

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

function buildBitrateCandidates(url) {
  if (!url || !/\.mp4(?:$|\?)/i.test(url)) return [url].filter(Boolean);
  const base320 = url.replace(/_(?:96|160|320)\.mp4/i, '_320.mp4');
  const base160 = url.replace(/_(?:96|160|320)\.mp4/i, '_160.mp4');
  const base96 = url.replace(/_(?:96|160|320)\.mp4/i, '_96.mp4');
  return Array.from(new Set([base320, base160, base96]));
}

async function probeMediaUrl(url) {
  if (!url) return false;
  try {
    const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(3500) });
    if (head.ok) return true;
    if (head.status !== 403 && head.status !== 405) return false;
  } catch {
    // Fall through to byte-range GET
  }

  try {
    const rangeRes = await fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-1' },
      signal: AbortSignal.timeout(3500),
    });
    rangeRes.body?.cancel?.().catch(() => {});
    return rangeRes.ok || rangeRes.status === 206;
  } catch {
    return false;
  }
}

async function resolveWorkingMediaUrl(url) {
  if (!url) return null;

  const cached = WORKING_URL_CACHE.get(url);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.resolved;
  }

  const candidates = buildBitrateCandidates(url);
  for (const candidate of candidates) {
    if (await probeMediaUrl(candidate)) {
      WORKING_URL_CACHE.set(url, {
        resolved: candidate,
        expiresAt: Date.now() + URL_CACHE_TTL_MS,
      });
      if (WORKING_URL_CACHE.size > 500) {
        const firstKey = WORKING_URL_CACHE.keys().next().value;
        if (firstKey) WORKING_URL_CACHE.delete(firstKey);
      }
      return candidate;
    }
  }

  return null;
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
 * Resolves a single matching JioSaavn stream URL (320 -> 160 -> 96kbps) for a track title/author.
 */
async function resolveSaavnStream(title, author) {
  const query = cleanTrackSearchQuery(title, author);
  if (!query) return null;

  const tracks = await searchSaavnTracks(query, 4);
  for (const item of tracks) {
    const workingUrl = await resolveWorkingMediaUrl(item.streamUrl);
    if (workingUrl) {
      return {
        url: workingUrl,
        title: item.title,
        durationSec: item.durationSec,
      };
    }
  }
  return null;
}

/**
 * Transcodes any URL or Readable audio stream to crisp, low-CPU 96kbps Ogg/Opus via C FFmpeg
 * into a 512KB RAM buffer (~40s of Opus packets), bypassing JS Opus encoding overhead.
 * Waits for the initial Ogg/Opus header & audio bytes so broken URLs fail fast and trigger fallbacks.
 */
async function openBufferedOggStream(input, { seekSec = 0, headers = null } = {}) {
  let target = input;
  const isUrlInput = typeof input === 'string';

  if (isUrlInput) {
    if (/saavncdn\.com/i.test(input)) {
      const workingUrl = await resolveWorkingMediaUrl(input);
      if (!workingUrl) {
        throw new Error('Audio stream URL is unavailable on CDN');
      }
      target = workingUrl;
    }
  } else if (!(input instanceof Readable)) {
    throw new Error('Unsupported audio stream input');
  }

  const args = [];
  const isHttp = isUrlInput && /^https?:\/\//i.test(target);
  if (isHttp) {
    args.push(
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_on_network_error', '1',
      '-reconnect_delay_max', '5',
      '-rw_timeout', '10000000'
    );
    if (headers && typeof headers === 'object') {
      const headerStr = Object.entries(headers)
        .filter(([, v]) => Boolean(v))
        .map(([k, v]) => `${k}: ${v}`)
        .join('\r\n');
      if (headerStr) {
        args.push('-headers', headerStr);
      }
    }
  }

  const safeSeek = Number.isFinite(seekSec) && seekSec > 0 ? Math.floor(seekSec * 1000) / 1000 : 0;
  if (safeSeek > 0 && isUrlInput) {
    args.push('-ss', String(safeSeek));
  }

  args.push('-i', isUrlInput ? target : 'pipe:0');
  if (safeSeek > 0 && !isUrlInput) {
    args.push('-ss', String(safeSeek));
  }

  args.push(
    '-vn',
    '-sn',
    '-dn',
    '-c:a', 'libopus',
    '-b:a', '96k',
    '-vbr', 'constrained',
    '-compression_level', '2',
    '-application', 'audio',
    '-frame_duration', '20',
    '-ar', '48000',
    '-ac', '2',
    '-f', 'ogg',
    'pipe:1'
  );

  const ff = spawn(ffmpegPath || 'ffmpeg', args, {
    stdio: [isUrlInput ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  });

  const opusBuffer = new PassThrough({ highWaterMark: 512 * 1024 });
  let lastStderr = '';
  let bytesSeen = 0;
  let cleanedUp = false;

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      if (!isUrlInput && typeof input.destroy === 'function' && !input.destroyed) {
        input.destroy();
      }
    } catch {}
    try {
      if (!ff.killed) ff.kill('SIGKILL');
    } catch {}
  };

  if (!isUrlInput) {
    ff.stdin.on('error', () => {});
    input.on('error', (err) => {
      if (!opusBuffer.destroyed) opusBuffer.destroy(err);
      cleanup();
    });
    input.pipe(ff.stdin);
  }

  ff.stderr.on('data', (chunk) => {
    const line = chunk.toString().trim();
    if (line) lastStderr = line.slice(-220);
    if (line.toLowerCase().includes('error')) {
      console.error('[FFmpeg Opus Error]', line.slice(0, 200));
    }
  });

  ff.stdout.on('error', (err) => {
    if (!opusBuffer.destroyed) opusBuffer.destroy(err);
  });

  opusBuffer.on('close', cleanup);
  opusBuffer.on('error', cleanup);

  ff.stdout.pipe(opusBuffer);

  await new Promise((resolve, reject) => {
    let settled = false;
    const finishOk = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      detach();
      resolve();
    };
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      detach();
      cleanup();
      if (!opusBuffer.destroyed) opusBuffer.destroy();
      reject(err);
    };

    const timer = setTimeout(() => {
      finishErr(new Error('Audio stream startup timed out (8s)'));
    }, 8000);
    timer.unref();

    const onStdoutData = (chunk) => {
      bytesSeen += chunk.length;
      if (bytesSeen >= 4096) {
        finishOk();
      }
    };
    const onStdoutEnd = () => {
      if (bytesSeen > 0) finishOk();
      else finishErr(new Error(lastStderr || 'Audio stream closed with no output'));
    };
    const onProcessError = (err) => finishErr(err);
    const onProcessClose = (code) => {
      if (code === 0 && bytesSeen > 0) finishOk();
      else finishErr(new Error(lastStderr || `FFmpeg exited with code ${code}`));
    };

    const detach = () => {
      ff.stdout.off('data', onStdoutData);
      ff.stdout.off('end', onStdoutEnd);
      ff.off('error', onProcessError);
      ff.off('close', onProcessClose);
    };

    ff.stdout.on('data', onStdoutData);
    ff.stdout.once('end', onStdoutEnd);
    ff.once('error', onProcessError);
    ff.once('close', onProcessClose);
  });

  ff.on('error', (err) => {
    if (!opusBuffer.destroyed) opusBuffer.destroy(err);
  });

  return {
    stream: opusBuffer,
    $fmt: StreamType.OggOpus,
  };
}

async function openSaavnBufferedStream(url, options = {}) {
  return openBufferedOggStream(url, options);
}

module.exports = {
  searchSaavnTracks,
  fetchSaavnSongById,
  fetchSaavnRecommendations,
  normalizeTitleKey,
  resolveWorkingMediaUrl,
  resolveSaavnStream,
  openBufferedOggStream,
  openSaavnBufferedStream,
  cleanTrackSearchQuery,
};
