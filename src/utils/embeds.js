const { EmbedBuilder } = require('discord.js');
const { QueueRepeatMode } = require('discord-player');

const COLORS = {
  PRIMARY: 0x7c3aed,   // Aura Violet
  PLAYING: 0x8b5cf6,   // Bright Purple
  PAUSED: 0xf59e0b,    // Amber
  ADDED: 0x10b981,     // Emerald
  INFO: 0x3b82f6,      // Blue
  ERROR: 0xef4444,     // Red
};

const SOURCE_META = {
  youtube: { label: 'YouTube', emoji: '🔴' },
  spotify: { label: 'Spotify', emoji: '🟢' },
  soundcloud: { label: 'SoundCloud', emoji: '🟠' },
  apple_music: { label: 'Apple Music', emoji: '🍎' },
  arbitrary: { label: 'Direct Link', emoji: '🔗' },
  attachment: { label: 'Audio File', emoji: '📎' },
};

function getSourceBadge(track) {
  if (track?.metadata?.sourceLabel === 'studio') {
    return '🎵 Studio';
  }
  const meta = SOURCE_META[track?.source] || { label: 'Audio', emoji: '🎵' };
  return `${meta.emoji} ${meta.label}`;
}

function getRepeatLabel(mode) {
  switch (mode) {
    case QueueRepeatMode.TRACK:
      return '🔂 Track';
    case QueueRepeatMode.QUEUE:
      return '🔁 Queue';
    case QueueRepeatMode.AUTOPLAY:
      return '♾️ Autoplay';
    default:
      return '➡️ Off';
  }
}

function buildProgressBar(queue, size = 10) {
  const timestamp = queue.node.getTimestamp();
  if (!timestamp || timestamp.total.value === 0) {
    return queue.currentTrack?.raw?.live
      ? '`🔴 LIVE`'
      : `\`0:00\` ●${'─'.repeat(size - 1)} \`Playing\``;
  }

  const current = timestamp.current.value;
  const total = timestamp.total.value;
  const ratio = Math.min(Math.max(current / total, 0), 1);
  const index = Math.round(ratio * (size - 1));

  let bar = '';
  for (let i = 0; i < size; i++) {
    bar += i === index ? '●' : '─';
  }

  return `\`${timestamp.current.label}\` ${bar} \`${timestamp.total.label}\``;
}

function truncate(text, max = 60) {
  if (!text) return 'Unknown';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Builds the minimal FlaviBot-inspired Now Playing embed.
 */
function createNowPlayingEmbed(queue, track) {
  const isPaused = queue.node.isPaused();
  const nextTrack = queue.tracks.at(0);
  const progress = buildProgressBar(queue);
  const upNextText = nextTrack
    ? `[${truncate(nextTrack.title, 30)}](${nextTrack.url})`
    : '_None_';

  const autoplayLabel =
    queue.repeatMode === QueueRepeatMode.AUTOPLAY ? '♾️ Autoplay On' : '♾️ Autoplay Off';
  const loopLabel =
    queue.repeatMode === QueueRepeatMode.AUTOPLAY
      ? '➡️ Loop Off'
      : getRepeatLabel(queue.repeatMode);

  const embed = new EmbedBuilder()
    .setColor(isPaused ? COLORS.PAUSED : COLORS.PRIMARY)
    .setAuthor({
      name: isPaused ? 'Paused' : 'Now Playing',
    })
    .setTitle(truncate(track.title, 70))
    .setURL(track.url || null)
    .setDescription(
      [
        `${truncate(track.author || 'Unknown Artist', 40)} • ${track.requestedBy || 'Autoplay'}`,
        '',
        progress,
        '',
        `${loopLabel}  •  ${autoplayLabel}  •  ⏭️ ${upNextText}`,
      ].join('\n')
    )
    .setFooter({
      text: `${getSourceBadge(track)} • ${queue.tracks.size} in queue • ⬇️ Download • ❔ Commands`,
    });

  if (track.thumbnail) {
    embed.setThumbnail(track.thumbnail);
  }

  return embed;
}

/**
 * Builds a minimal embed when a single track or playlist is added to the queue.
 */
function createQueuedEmbed({ track, playlist, queue, position }) {
  if (playlist) {
    const embed = new EmbedBuilder()
      .setColor(COLORS.ADDED)
      .setDescription(
        `📑 Queued **${playlist.tracks.length} tracks** from [${truncate(playlist.title, 55)}](${playlist.url || track.url}) • ${track.requestedBy || 'Unknown'}`
      );
    if (playlist.thumbnail || track.thumbnail) {
      embed.setThumbnail(playlist.thumbnail || track.thumbnail);
    }
    return embed;
  }

  const posText = position === 0 ? 'Playing now' : `#${position} in queue`;
  const embed = new EmbedBuilder()
    .setColor(COLORS.ADDED)
    .setDescription(
      `✅ Queued [${truncate(track.title, 55)}](${track.url}) \`${track.duration || 'Live'}\` • **${posText}**`
    );

  return embed;
}

/**
 * Builds a clean embed listing all music & VC commands.
 */
function createCommandsEmbed() {
  return new EmbedBuilder()
    .setColor(COLORS.PRIMARY)
    .setTitle('🎛️ Aura VC — Commands')
    .setDescription(
      'Play from **YouTube, Spotify, SoundCloud, Apple Music, direct links**, or just paste a link in **VC chat**!'
    )
    .addFields(
      {
        name: '▶️ Playback & VC',
        value: [
          '`/connect` • `/disconnect` — Join or leave VC',
          '`/play <link or search>` — Play or queue music',
          '`/pause` • `/skip [to]` • `/previous` • `/stop`',
          '`/seek <time>` — Jump to timestamp (e.g. `1:30`)',
        ].join('\n'),
      },
      {
        name: '📜 Queue & Audio',
        value: [
          '`/nowplaying` • `/queue [page]` • `/shuffle`',
          '`/remove <number>` • `/clear` • `/music fix`',
          '`/autoplay` • `/loop <mode>` • `/filter <preset>`',
        ].join('\n'),
      },
      {
        name: '🎙️ Server & Admin',
        value: [
          '`/jtc set` • `/jtc status` • `/jtc disable` • `/setpfp` • `/autofix`',
          '`/vc move` • `/vc disconnect` • `/vc flight` • `/flight`',
          '`/vc ban` • `/vc unban` • `/vc timeout` • `/vc status`',
        ].join('\n'),
      }
    )
    .setFooter({ text: 'Use the icon buttons under Now Playing for instant control' });
}

/**
 * Builds a paginated queue embed.
 */
function createQueueEmbed(queue, page = 1, pageSize = 10) {
  const tracks = queue.tracks.toArray();
  const totalPages = Math.max(1, Math.ceil(tracks.length / pageSize));
  const safePage = Math.min(Math.max(page, 1), totalPages);
  const start = (safePage - 1) * pageSize;
  const slice = tracks.slice(start, start + pageSize);

  const current = queue.currentTrack;
  const lines = [];

  if (current) {
    lines.push(
      `**🎶 Now Playing:**\n[${truncate(current.title, 55)}](${current.url}) • \`${current.duration || '--:--'}\` (${current.requestedBy || 'Autoplay'})\n`
    );
  }

  if (slice.length === 0) {
    lines.push('_No upcoming tracks in the queue. Use `/play` to add songs!_');
  } else {
    lines.push('**📜 Up Next:**');
    slice.forEach((t, idx) => {
      const num = start + idx + 1;
      lines.push(
        `**${num}.** [${truncate(t.title, 48)}](${t.url}) • \`${t.duration || '--:--'}\` — ${t.requestedBy || 'Autoplay'}`
      );
    });
  }

  return {
    page: safePage,
    totalPages,
    embed: new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setTitle(`🎧 Music Queue (${tracks.length} upcoming)`)
      .setDescription(lines.join('\n'))
      .addFields(
        {
          name: '♾️ Autoplay',
          value: queue.repeatMode === QueueRepeatMode.AUTOPLAY ? 'On' : 'Off',
          inline: true,
        },
        { name: '🔁 Loop', value: getRepeatLabel(queue.repeatMode), inline: true },
        { name: '⏳ Total Time', value: `\`${queue.durationFormatted || '0:00'}\``, inline: true }
      )
      .setFooter({ text: `Page ${safePage} of ${totalPages}` })
      .setTimestamp(),
  };
}

function createInfoEmbed(title, description, color = COLORS.INFO) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(description)
    .setTimestamp();
}

function createErrorEmbed(description) {
  return new EmbedBuilder()
    .setColor(COLORS.ERROR)
    .setTitle('❌ Unable to Complete Action')
    .setDescription(description)
    .setTimestamp();
}

module.exports = {
  COLORS,
  getSourceBadge,
  getRepeatLabel,
  createNowPlayingEmbed,
  createQueuedEmbed,
  createQueueEmbed,
  createCommandsEmbed,
  createInfoEmbed,
  createErrorEmbed,
};
