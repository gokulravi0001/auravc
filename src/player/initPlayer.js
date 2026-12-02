const ffmpegPath = require('ffmpeg-static');
if (ffmpegPath && !process.env.FFMPEG_PATH) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const { Player, QueryType } = require('discord-player');
const { DefaultExtractors, SoundCloudExtractor } = require('@discord-player/extractor');
const { YoutubeExtractor } = require('discord-player-youtubei');
const {
  createNowPlayingEmbed,
  createInfoEmbed,
  createErrorEmbed,
  COLORS,
} = require('../utils/embeds');
const { createPlayerControls } = require('../utils/controls');
const { resolveSaavnStream, cleanTrackSearchQuery } = require('../utils/saavnStream');

const DEFAULT_VOLUME = Math.min(
  150,
  Math.max(1, Number.parseInt(process.env.DEFAULT_VOLUME || '80', 10) || 80)
);

function getQueueNodeOptions(channel) {
  return {
    metadata: {
      channel,
      nowPlayingMessage: null,
    },
    volume: DEFAULT_VOLUME,
    selfDeaf: false,
    leaveOnEmpty: true,
    leaveOnEmptyCooldown: 60_000,
    leaveOnEnd: true,
    leaveOnEndCooldown: 120_000,
    bufferingTimeout: 15_000,
  };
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
    skipFFmpeg: false,
    connectionTimeout: 15_000,
    probeTimeout: 5_000,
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

  await player.extractors.register(YoutubeExtractor, {});
  await player.extractors.loadMulti(DefaultExtractors);

  // Wrap YoutubeExtractor stream extraction with a fast 6s timeout + JioSaavn/SoundCloud fallback
  // so YouTube 403 blocks on cloud IPs never cause silent 1-second track skips.
  const ytExtractor = player.extractors.store.get(YoutubeExtractor.identifier);
  const scExtractor = player.extractors.store.get(SoundCloudExtractor.identifier);
  if (ytExtractor && typeof ytExtractor._stream === 'function') {
    const originalStream = ytExtractor._stream.bind(ytExtractor);
    ytExtractor._stream = async (info) => {
      try {
        const ytStream = await Promise.race([
          originalStream(info),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('YouTube stream extraction timed out (6s)')), 6_000)
          ),
        ]);
        if (ytStream) return ytStream;
      } catch (ytErr) {
        console.warn(`[YouTubeStreamFallback] "${info.title}": ${ytErr.message}`);
      }

      const saavn = await resolveSaavnStream(info.title, info.author);
      if (saavn?.url) {
        console.log(`[StreamFallback] JioSaavn 320kbps matched "${saavn.title}" (${saavn.durationSec}s)`);
        return saavn.url;
      }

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
            const scStream = await scExtractor.stream(scTrack).catch(() => null);
            if (scStream) {
              console.log(`[StreamFallback] SoundCloud matched "${scTrack.title}" (${scTrack.duration})`);
              return scStream;
            }
          }
        }
      }

      throw new Error('Could not extract audio stream from YouTube, JioSaavn, or SoundCloud');
    };
  }

  player.events.on('playerStart', async (queue, track) => {
    console.log(
      `[PlayerStart] "${track.title}" by ${track.author} (${track.source}, ${track.duration})`
    );
    await cleanupNowPlayingMessage(queue);

    const channel = queue.metadata?.channel;
    if (!channel) return;

    try {
      const msg = await channel.send({
        embeds: [createNowPlayingEmbed(queue, track)],
        components: createPlayerControls(queue),
      });
      queue.metadata.nowPlayingMessage = msg;
    } catch (err) {
      console.error('[PlayerStart Send Error]', err.message);
    }
  });

  player.events.on('emptyQueue', async (queue) => {
    await cleanupNowPlayingMessage(queue);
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

  player.events.on('emptyChannel', async (queue) => {
    await cleanupNowPlayingMessage(queue);
    const channel = queue.metadata?.channel;
    if (!channel) return;

    await channel
      .send({
        embeds: [
          createInfoEmbed(
            '👋 Left Voice Channel',
            'Everyone left the voice channel, so I disconnected to save resources.',
            COLORS.INFO
          ),
        ],
      })
      .catch(() => {});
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
