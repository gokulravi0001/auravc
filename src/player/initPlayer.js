const ffmpegPath = require('ffmpeg-static');
if (ffmpegPath && !process.env.FFMPEG_PATH) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const { Player, QueryType } = require('discord-player');
const { DefaultExtractors, SoundCloudExtractor, SpotifyExtractor } = require('@discord-player/extractor');
const { YoutubeExtractor } = require('discord-player-youtubei');
const { SaavnExtractor } = require('./SaavnExtractor');
const {
  createNowPlayingEmbed,
  createInfoEmbed,
  createErrorEmbed,
  COLORS,
} = require('../utils/embeds');
const { createPlayerControls } = require('../utils/controls');
const {
  resolveWorkingMediaUrl,
  resolveSaavnStream,
  openBufferedOggStream,
  cleanTrackSearchQuery,
} = require('../utils/saavnStream');

function getQueueNodeOptions(channel) {
  return {
    metadata: {
      channel,
      nowPlayingMessage: null,
    },
    volume: 100,
    disableVolume: true,
    selfDeaf: true,
    disableEqualizer: true,
    disableBiquad: true,
    disableFilterer: true,
    disableCompressor: true,
    disableResampler: true,
    disableReverb: true,
    disableSeeker: true,
    leaveOnEmpty: false,
    leaveOnEnd: false,
    leaveOnStop: false,
    bufferingTimeout: 250,
  };
}

function hasQueueFilters(player, track) {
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

function consumePendingSeekSec(track, filtersActive) {
  const seekMs = track.metadata?.pendingSeekMs || 0;
  if (track.metadata && 'pendingSeekMs' in track.metadata) {
    delete track.metadata.pendingSeekMs;
  }
  if (!filtersActive && seekMs > 0) {
    track.metadata = { ...(track.metadata || {}), appliedSeekMs: seekMs };
  }
  return seekMs / 1000;
}

/**
 * Deletes the previous Now Playing message for a guild queue if it exists.
 */
async function cleanupNowPlayingMessage(queue) {
  const prevMsg = queue.metadata?.nowPlayingMessage;
  if (!prevMsg) return;

  queue.metadata.nowPlayingMessage = null;
  await prevMsg.delete().catch(() => {});
}

/**
 * Initializes the discord-player instance, registers extractors for
 * YouTube, Spotify, SoundCloud, Apple Music, Vimeo, attachments, and direct URLs.
 */
async function initPlayer(client) {
  const player = new Player(client, {
    skipFFmpeg: true,
    connectionTimeout: 15_000,
    probeTimeout: 5_000,
    lagMonitor: 60_000,
  });

  player.on('error', (err) => {
    console.error('[Player Core Error]', err.message);
  });

  player.on('debug', (msg) => {
    const text = String(msg);
    if (
      text.includes('[YouTube') ||
      text.includes('failed') ||
      text.includes('Error') ||
      text.includes('Fallback')
    ) {
      console.log('[PlayerDebug]', text.slice(0, 240));
    }
  });

  await player.extractors.register(SaavnExtractor, {});

  // Only try lightweight VISIONOS client for YouTube so blocked cloud IPs fail in ~100ms
  // without spawning heavy background BotGuard/JSDOM worker threads that starve audio CPU.
  await player.extractors.register(YoutubeExtractor, {
    downloads: {
      trialOrder: ['adaptive'],
      adaptiveStream: {
        customClientOrder: [
          {
            client: 'VISIONOS',
            requirePoToken: false,
            requireDecipher: false,
          },
        ],
      },
    },
  });
  await player.extractors.loadMulti(DefaultExtractors);

  // Stream Spotify tracks via buffered JioSaavn 320kbps first for accurate studio audio,
  // falling back to SoundCloud / YouTube bridge only when not in catalog.
  const saavnExtractor = player.extractors.store.get(SaavnExtractor.identifier);
  const spExtractor = player.extractors.store.get(SpotifyExtractor.identifier);
  const ytExtractor = player.extractors.store.get(YoutubeExtractor.identifier);
  const scExtractor = player.extractors.store.get(SoundCloudExtractor.identifier);

  async function resolveStreamViaUrl(url, track, filtersActive, seekSec) {
    if (filtersActive) return url;
    return await openBufferedOggStream(url, { seekSec });
  }

  // Wrap SoundCloud direct streams into buffered Ogg/Opus when filters are off
  if (scExtractor && typeof scExtractor.stream === 'function') {
    const originalScStream = scExtractor.stream.bind(scExtractor);
    scExtractor.stream = async (info) => {
      const filtersActive = hasQueueFilters(player, info);
      const seekSec = consumePendingSeekSec(info, filtersActive);
      const scResult = await originalScStream(info);
      if (filtersActive) return scResult;
      try {
        return await openBufferedOggStream(scResult, { seekSec });
      } catch (err) {
        if (info.metadata) delete info.metadata.appliedSeekMs;
        throw err;
      }
    };
  }

  if (spExtractor) {
    spExtractor._stream = async (_url, info) => {
      const filtersActive = hasQueueFilters(player, info);
      const seekSec = consumePendingSeekSec(info, filtersActive);

      if (info.metadata?.saavnStreamUrl) {
        const working = await resolveWorkingMediaUrl(info.metadata.saavnStreamUrl);
        if (working) {
          info.metadata.saavnStreamUrl = working;
          try {
            return await resolveStreamViaUrl(working, info, filtersActive, seekSec);
          } catch (err) {
            console.warn(`[SpotifyCachedStreamFallback] "${info.title}": ${err.message}`);
          }
        }
      }

      const saavn = await resolveSaavnStream(info.title, info.author);
      if (saavn?.url) {
        info.metadata = { ...(info.metadata || {}), saavnStreamUrl: saavn.url };
        console.log(`[Spotify->Studio] "${info.title}" -> "${saavn.title}" (${saavn.durationSec}s)`);
        try {
          return await resolveStreamViaUrl(saavn.url, info, filtersActive, seekSec);
        } catch (err) {
          console.warn(`[SpotifyStudioFallback] "${info.title}": ${err.message}`);
        }
      }

      if (info.metadata) delete info.metadata.appliedSeekMs;
      const bridged = await spExtractor.context.requestBridge(info, spExtractor).catch(() => null);
      if (bridged?.result) return bridged.result;
      throw new Error(`Could not stream Spotify track "${info.title}"`);
    };

    if (saavnExtractor) {
      spExtractor.getRelatedTracks = (track, history) =>
        saavnExtractor.getRelatedTracks(track, history);
    }
  }

  // Wrap YoutubeExtractor stream extraction with timeout + buffered Ogg/Opus + JioSaavn/SoundCloud fallback.
  if (ytExtractor && saavnExtractor) {
    const originalYtRelated = ytExtractor.getRelatedTracks.bind(ytExtractor);
    ytExtractor.getRelatedTracks = async (track, history) => {
      const studioRelated = await saavnExtractor.getRelatedTracks(track, history).catch(() => null);
      if (studioRelated?.tracks?.length > 0) return studioRelated;
      return originalYtRelated(track, history);
    };
  }
  if (ytExtractor && typeof ytExtractor._stream === 'function') {
    const originalStream = ytExtractor._stream.bind(ytExtractor);
    ytExtractor._stream = async (info) => {
      const filtersActive = hasQueueFilters(player, info);
      const seekSec = consumePendingSeekSec(info, filtersActive);

      if (info.metadata?.saavnStreamUrl) {
        const working = await resolveWorkingMediaUrl(info.metadata.saavnStreamUrl);
        if (working) {
          info.metadata.saavnStreamUrl = working;
          try {
            return await resolveStreamViaUrl(working, info, filtersActive, seekSec);
          } catch (err) {
            console.warn(`[YouTubeCachedSaavnFallback] "${info.title}": ${err.message}`);
          }
        }
      }

      try {
        const ytStream = await Promise.race([
          originalStream(info),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('YouTube stream extraction timed out (7s)')), 7_000)
          ),
        ]);
        if (ytStream) {
          if (filtersActive) return ytStream;
          return await openBufferedOggStream(ytStream, { seekSec });
        }
      } catch (ytErr) {
        console.warn(`[YouTubeStreamFallback] "${info.title}": ${ytErr.message}`);
      }

      const saavn = await resolveSaavnStream(info.title, info.author);
      if (saavn?.url) {
        console.log(`[StreamFallback] JioSaavn buffered "${saavn.title}" (${saavn.durationSec}s)`);
        info.metadata = { ...(info.metadata || {}), saavnStreamUrl: saavn.url };
        try {
          return await resolveStreamViaUrl(saavn.url, info, filtersActive, seekSec);
        } catch (err) {
          console.warn(`[SaavnFallbackError] "${info.title}": ${err.message}`);
        }
      }

      if (info.metadata) delete info.metadata.appliedSeekMs;

      if (scExtractor) {
        const query = cleanTrackSearchQuery(info.title, info.author);
        if (query) {
          const scRes = await player
            .search(query, {
              requestedBy: info.requestedBy,
              searchEngine: QueryType.SOUNDCLOUD_SEARCH,
            })
            .catch(() => null);
          const scTrack =
            scRes?.tracks?.find((t) => t.durationMS > 35_000) || scRes?.tracks?.[0];
          if (scTrack) {
            if (seekSec > 0 && !filtersActive) {
              scTrack.metadata = {
                ...(scTrack.metadata || {}),
                pendingSeekMs: Math.round(seekSec * 1000),
              };
            }
            const scStream = await scExtractor.stream(scTrack).catch(() => null);
            if (scStream) {
              if (seekSec > 0 && !filtersActive) {
                info.metadata = {
                  ...(info.metadata || {}),
                  appliedSeekMs: Math.round(seekSec * 1000),
                };
              }
              console.log(`[StreamFallback] SoundCloud matched "${scTrack.title}" (${scTrack.duration})`);
              return scStream;
            }
          }
        }
      }

      throw new Error('Could not extract audio stream from YouTube, JioSaavn, or SoundCloud');
    };
  }

  player.events.on('connection', (queue) => {
    if (queue.dispatcher?.audioPlayer?.behaviors) {
      // Allow up to 5 seconds (250 x 20ms) of network/CPU jitter before cutting off playback
      queue.dispatcher.audioPlayer.behaviors.maxMissedFrames = 250;
    }
  });

  player.events.on('willPlayTrack', (queue, track, trackStreamConfig, done) => {
    if (track.metadata?.appliedSeekMs != null) {
      if (!queue.filters.ffmpeg.args.length && trackStreamConfig?.playerConfig) {
        trackStreamConfig.playerConfig.seek = 0;
      }
      delete track.metadata.appliedSeekMs;
    }
    done();
  });

  player.events.on('playerStart', async (queue, track) => {
    console.log(
      `[PlayerStart] "${track.title}" by ${track.author} (${track.source}, ${track.duration})`
    );
    await cleanupNowPlayingMessage(queue);

    let channel = queue.metadata?.channel || queue.channel;
    if (!channel) return;

    const payload = {
      embeds: [createNowPlayingEmbed(queue, track)],
      components: createPlayerControls(queue),
    };

    try {
      const msg = await channel.send(payload);
      queue.metadata = { ...(queue.metadata || {}), channel, nowPlayingMessage: msg };
    } catch (err) {
      console.error(`[PlayerStart Send Error] (${channel.id}):`, err.message);
      // Fall back to the voice channel's built-in text chat if the original text channel blocks embeds/messages
      if (queue.channel && queue.channel.id !== channel.id) {
        try {
          const fallbackMsg = await queue.channel.send(payload);
          queue.metadata = {
            ...(queue.metadata || {}),
            channel: queue.channel,
            nowPlayingMessage: fallbackMsg,
          };
        } catch (fallbackErr) {
          console.error('[PlayerStart Fallback Send Error]', fallbackErr.message);
        }
      }
    }
  });

  player.events.on('emptyQueue', async (queue) => {
    await cleanupNowPlayingMessage(queue);
    if (queue.metadata?.suppressEmptyNotice) {
      queue.metadata.suppressEmptyNotice = false;
      return;
    }
    const channel = queue.metadata?.channel;
    if (!channel) return;

    await channel
      .send({
        embeds: [
          createInfoEmbed(
            '✅ Queue Finished',
            'All tracks have been played. Use `/play` anytime to queue more music!',
            COLORS.PRIMARY
          ),
        ],
      })
      .catch(() => {});
  });

  player.events.on('disconnect', async (queue) => {
    await cleanupNowPlayingMessage(queue);
  });

  player.events.on('playerError', (queue, error, track) => {
    console.error(`[PlayerError] (${track?.title || 'unknown'}): ${error.message}`);

    const channel = queue.metadata?.channel;
    if (!channel) return;

    channel
      .send({
        embeds: [
          createErrorEmbed(
            `Skipped a track because it failed to stream:\n\`${error.message.slice(0, 180)}\``
          ),
        ],
      })
      .catch(() => {});
  });

  player.events.on('error', (queue, error) => {
    console.error(`[QueueError] ${error.message}`);
  });

  return player;
}

module.exports = {
  initPlayer,
  cleanupNowPlayingMessage,
  getQueueNodeOptions,
};
