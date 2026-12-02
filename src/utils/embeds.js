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

function buildProgressBar(queue, size = 14) {
  const timestamp = queue.node.getTimestamp();
  if (!timestamp || timestamp.total.value === 0) {
    return queue.currentTrack?.raw?.live ? '`🔴 LIVE`' : `\`0:00\` 🔘${'▬'.repeat(size - 1)} \`Playing\``;
  }

  const current = timestamp.current.value;
  const total = timestamp.total.value;
  const ratio = Math.min(Math.max(current / total, 0), 1);
  const index = Math.round(ratio * (size - 1));

  let bar = '';
  for (let i = 0; i < size; i++) {
    bar += i === index ? '🔘' : '▬';
  }

  return `\`${timestamp.current.label}\` ${bar} \`${timestamp.total.label}\``;
}

function truncate(text, max = 60) {
  if (!text) return 'Unknown';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Builds the main interactive Now Playing embed.
 */
function createNowPlayingEmbed(queue, track) {
  const isPaused = queue.node.isPaused();
  const nextTrack = queue.tracks.at(0);
  const progress = buildProgressBar(queue);
  const upNextText = nextTrack
    ? `[${truncate(nextTrack.title, 36)}](${nextTrack.url}) (\`${nextTrack.duration}\`)`
    : '_Queue empty_';

  const embed = new EmbedBuilder()
    .setColor(isPaused ? COLORS.PAUSED : COLORS.PLAYING)
    .setAuthor({
      name: `${isPaused ? '⏸️ Paused' : '🎶 Now Playing'} • ${getSourceBadge(track)}`,
    })
    .setTitle(truncate(track.title, 80))
    .setURL(track.url || null)
    .setDescription(
      [
        `by **${truncate(track.author || 'Unknown Artist', 45)}** • 🙋 ${track.requestedBy || 'Autoplay'}`,
        '',
        progress,
        '',
        `🔊 **${queue.node.volume}%**  •  🔁 **${getRepeatLabel(queue.repeatMode)}**  •  ⏭️ ${upNextText}`,
      ].join('\n')
    )
    .addFields({
      name: '🎛️ Music Commands',
      value: [
        '**VC & Play:** `/connect` `/disconnect` `/play` `/pause` `/skip` `/previous` `/stop` `/seek`',
        '**Queue:** `/nowplaying` `/queue` `/shuffle` `/remove` `/clear` `/help`',
        '**Audio:** `/volume` `/loop` `/filter`',
      ].join('\n'),
      inline: false,
    })
    .setFooter({
      text: `${queue.tracks.size} upcoming • Use buttons below or slash commands`,
    })
    .setTimestamp();

  if (track.thumbnail) {
    embed.setThumbnail(track.thumbnail);
  }

  return embed;
}

/**
 * Builds an embed when a single track or playlist is added to the queue.
 */
function createQueuedEmbed({ track, playlist, queue, position }) {
  if (playlist) {
    const embed = new EmbedBuilder()
      .setColor(COLORS.ADDED)
      .setAuthor({ name: `📑 Playlist Added • ${getSourceBadge(track)}` })
      .setTitle(truncate(playlist.title, 80))
      .setURL(playlist.url || null)
      .setDescription(`Added **${playlist.tracks.length} tracks** to the queue.`)
      .addFields(
        { name: '🙋 Requested By', value: `${track.requestedBy || 'Unknown'}`, inline: true },
        { name: '📋 Queue Size', value: `${queue.tracks.size} upcoming`, inline: true }
      )
      .setTimestamp();

    if (playlist.thumbnail || track.thumbnail) {
      embed.setThumbnail(playlist.thumbnail || track.thumbnail);
    }
    return embed;
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS.ADDED)
    .setAuthor({ name: `✅ Added to Queue • ${getSourceBadge(track)}` })
    .setTitle(truncate(track.title, 80))
    .setURL(track.url || null)
    .addFields(
      { name: '🎤 Artist', value: truncate(track.author, 40), inline: true },
      { name: '⏱️ Duration', value: `\`${track.duration || 'Live'}\``, inline: true },
      {
        name: '📍 Position',
        value: position === 0 ? 'Playing Now' : `#${position} in queue`,
        inline: true,
      }
    )
    .setTimestamp();

  if (track.thumbnail) {
    embed.setThumbnail(track.thumbnail);
  }

  return embed;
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
      `**🎶 Now Playing:**\n[${truncate(current.title, 55)}](${current.url}) • \`${current.duration}\` (${current.requestedBy || 'Autoplay'})\n`
    );
  }

  if (slice.length === 0) {
    lines.push('_No upcoming tracks in the queue. Use `/play` to add songs!_');
  } else {
    lines.push('**📜 Up Next:**');
    slice.forEach((t, idx) => {
      const num = start + idx + 1;
      lines.push(
        `**${num}.** [${truncate(t.title, 48)}](${t.url}) • \`${t.duration}\` — ${t.requestedBy || 'Autoplay'}`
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
        { name: '🔊 Volume', value: `${queue.node.volume}%`, inline: true },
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
  createInfoEmbed,
  createErrorEmbed,
};
