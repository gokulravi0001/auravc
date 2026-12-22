const { BaseExtractor, Track, QueryType, Util } = require('discord-player');
const {
  searchSaavnTracks,
  fetchSaavnSongById,
  fetchSaavnRecommendations,
  normalizeTitleKey,
  resolveWorkingMediaUrl,
  resolveSaavnStream,
  openSaavnBufferedStream,
  cleanTrackSearchQuery,
} = require('../utils/saavnStream');

function hasActiveFfmpegFilters(player, track) {
  for (const queue of player.queues.cache.values()) {
    if (
      !queue.deleted &&
      (queue.currentTrack?.id === track.id || queue.tracks.some((t) => t.id === track.id))
    ) {
      return queue.filters.ffmpeg.args.length > 0;
    }
  }
  return false;
}

const SAAVN_URL_REGEX = /^https?:\/\/(?:www\.)?jiosaavn\.com\/song\/([^/?#]+)\/([a-zA-Z0-9_-]+)/i;
const SAAVN_ID_PREFIX = /^saavn:([a-zA-Z0-9_-]+)$/i;

class SaavnExtractor extends BaseExtractor {
  static identifier = 'com.auravc.saavn-extractor';

  constructor(context, options) {
    super(context, options);
    // Prioritize clean studio tracks for text searches while leaving YouTube/Spotify URLs to their native extractors
    this.priority = 10;
    this.protocols = ['saavn'];
  }

  async activate() {
    this.protocols = ['saavn'];
  }

  async deactivate() {
    this.protocols = [];
  }

  async validate(query, type) {
    if (typeof query !== 'string' || !query.trim()) return false;
    const trimmed = query.trim();

    if (SAAVN_ID_PREFIX.test(trimmed) || SAAVN_URL_REGEX.test(trimmed)) {
      return true;
    }

    if (/^https?:\/\//i.test(trimmed)) {
      return false;
    }

    return [
      QueryType.AUTO,
      QueryType.AUTO_SEARCH,
      QueryType.ARBITRARY,
    ].includes(type);
  }

  buildTrack(item, requestedBy) {
    const track = new Track(this.context.player, {
      title: item.title,
      description: `${item.title} by ${item.author}`,
      author: item.author,
      url: item.url,
      thumbnail: item.thumbnail,
      duration: Util.buildTimeCode(Util.parseMS((item.durationSec || 0) * 1000)),
      views: 0,
      requestedBy,
      source: 'arbitrary',
      queryType: QueryType.ARBITRARY,
      metadata: {
        saavnId: item.id,
        saavnStreamUrl: item.streamUrl,
        sourceLabel: 'studio',
      },
      async requestMetadata() {
        return this.metadata;
      },
    });
    track.extractor = this;
    return track;
  }

  async handle(query, context) {
    const trimmed = query.trim();

    const idMatch = trimmed.match(SAAVN_ID_PREFIX);
    if (context.protocol === 'saavn' || idMatch) {
      const songId = idMatch ? idMatch[1] : trimmed;
      const song = await fetchSaavnSongById(songId);
      return song
        ? this.createResponse(null, [this.buildTrack(song, context.requestedBy)])
        : this.createResponse(null, []);
    }

    const urlMatch = trimmed.match(SAAVN_URL_REGEX);
    if (urlMatch) {
      const slugQuery = urlMatch[1].replace(/-/g, ' ');
      const results = await searchSaavnTracks(slugQuery, 5);
      const exact = results.find((r) => r.url === trimmed.split('?')[0]) || results[0];
      return exact
        ? this.createResponse(null, [this.buildTrack(exact, context.requestedBy)])
        : this.createResponse(null, []);
    }

    const items = await searchSaavnTracks(trimmed, 8);
    const tracks = items.map((item) => this.buildTrack(item, context.requestedBy));
    return this.createResponse(null, tracks);
  }

  async stream(info) {
    const filtersActive = hasActiveFfmpegFilters(this.context.player, info);
    const pendingSeekMs = info.metadata?.pendingSeekMs || 0;
    if (info.metadata && 'pendingSeekMs' in info.metadata) {
      delete info.metadata.pendingSeekMs;
    }

    const directUrl = info.metadata?.saavnStreamUrl;
    if (directUrl) {
      const workingUrl = await resolveWorkingMediaUrl(directUrl);
      if (workingUrl) {
        info.metadata.saavnStreamUrl = workingUrl;
        if (filtersActive) return workingUrl;
        try {
          if (pendingSeekMs > 0) info.metadata.appliedSeekMs = pendingSeekMs;
          return await openSaavnBufferedStream(workingUrl, { seekSec: pendingSeekMs / 1000 });
        } catch (err) {
          delete info.metadata.appliedSeekMs;
          console.warn(`[SaavnDirectFailed] "${info.title}": ${err.message}`);
        }
      }
    }

    const resolved = await resolveSaavnStream(info.title, info.author);
    if (resolved?.url) {
      info.metadata = { ...(info.metadata || {}), saavnStreamUrl: resolved.url };
      if (filtersActive) return resolved.url;
      if (pendingSeekMs > 0) info.metadata.appliedSeekMs = pendingSeekMs;
      try {
        return await openSaavnBufferedStream(resolved.url, { seekSec: pendingSeekMs / 1000 });
      } catch (err) {
        delete info.metadata.appliedSeekMs;
        throw err;
      }
    }

    throw new Error(`Could not stream "${info.title}" from studio catalog`);
  }

  async getRelatedTracks(track, history) {
    const historyTracks = history?.tracks?.toArray?.() || [];
    const seenUrls = new Set(historyTracks.map((t) => t.url));
    const seenTitles = new Set(historyTracks.map((t) => normalizeTitleKey(t.title)));

    seenUrls.add(track.url);
    seenTitles.add(normalizeTitleKey(track.title));

    let seedId = track.metadata?.saavnId || null;
    if (!seedId) {
      const seedQuery = cleanTrackSearchQuery(track.title, track.author);
      const matches = await searchSaavnTracks(seedQuery, 2);
      seedId = matches[0]?.id || null;
    }

    let candidates = seedId ? await fetchSaavnRecommendations(seedId) : [];

    // Fallback to artist search if recommendation list has no unseen songs
    const filterUnseen = (list) =>
      list.filter((item) => {
        const key = normalizeTitleKey(item.title);
        if (seenUrls.has(item.url) || (key && seenTitles.has(key))) return false;
        seenUrls.add(item.url);
        if (key) seenTitles.add(key);
        return true;
      });

    let fresh = filterUnseen(candidates);
    if (fresh.length === 0) {
      const artistQuery =
        track.author && !/unknown/i.test(track.author) ? track.author.split(',')[0].trim() : '';
      const byArtist = await searchSaavnTracks(artistQuery || cleanTrackSearchQuery(track.title, ''), 12);
      fresh = filterUnseen(byArtist);
    }

    return this.createResponse(
      null,
      fresh.map((item) => this.buildTrack(item, track.requestedBy))
    );
  }
}

module.exports = {
  SaavnExtractor,
};
