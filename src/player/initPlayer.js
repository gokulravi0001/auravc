const ffmpegPath = require('ffmpeg-static');
if (ffmpegPath && !process.env.FFMPEG_PATH) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const { Player, QueryType } = require('discord-player');
const { DefaultExtractors } = require('@discord-player/extractor');
const { YoutubeExtractor } = require('discord-player-youtubei');
const {
  createNowPlayingEmbed,
  createInfoEmbed,
  createErrorEmbed,
  COLORS,
} = require('../utils/embeds');
const { createPlayerControls } = require('../utils/controls');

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

  // Guard YoutubeExtractor stream extraction against hanging forever on cloud IPs
  const ytExtractor = player.extractors.store.get(YoutubeExtractor.identifier);
  if (ytExtractor && typeof ytExtractor._stream === 'function') {
    const originalStream = ytExtractor._stream.bind(ytExtractor);
    ytExtractor._stream = (info) =>
      Promise.race([
        originalStream(info),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('YouTube stream extraction timed out (12s)')), 12_000)
        ),
      ]);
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

  player.events.on('playerError', async (queue, error, track) => {
    console.error(`[PlayerError] (${track?.title || 'unknown'}): ${error.message}`);

    // Automatic SoundCloud fallback if YouTube/Spotify stream extraction fails on cloud IP
    if (track && track.source !== 'soundcloud' && !track.metadata?.isFallback) {
      try {
        const searchTerms = `${track.title} ${track.author && track.author !== 'Unknown Artist' ? track.author : ''}`.trim();
        const fallback = await player.search(searchTerms, {
          requestedBy: track.requestedBy,
          searchEngine: QueryType.SOUNDCLOUD_SEARCH,
        });

        const altTrack = fallback.tracks.find((t) => t.durationMS > 30_000) || fallback.tracks[0];
        if (altTrack) {
          altTrack.metadata = { ...(altTrack.metadata || {}), isFallback: true };
          console.log(`[StreamFallback] Retrying via SoundCloud: "${altTrack.title}" (${altTrack.duration})`);
          queue.insertTrack(altTrack, 0);
          return;
        }
      } catch (fbErr) {
        console.error('[StreamFallback Error]', fbErr.message);
      }
    }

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
