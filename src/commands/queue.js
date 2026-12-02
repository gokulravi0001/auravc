const { SlashCommandBuilder, MessageFlags, EmbedBuilder } = require('discord.js');
const {
  createNowPlayingEmbed,
  createQueueEmbed,
  createInfoEmbed,
  createErrorEmbed,
  COLORS,
} = require('../utils/embeds');
const { createPlayerControls, createQueuePaginationRow } = require('../utils/controls');
const { ensureActiveQueue } = require('../utils/voiceChecks');
const { cleanupNowPlayingMessage } = require('../player/initPlayer');
const { refreshNowPlayingMessage } = require('../player/handleButtons');

const queueCommand = {
  data: new SlashCommandBuilder()
    .setName('queue')
    .setDescription('View the upcoming music queue')
    .addIntegerOption((opt) =>
      opt.setName('page').setDescription('Page number').setMinValue(1)
    ),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction, { requireSameVC: false });
    if (!queue) return;

    const requestedPage = interaction.options.getInteger('page') || 1;
    const { embed, page, totalPages } = createQueueEmbed(queue, requestedPage);

    return interaction.reply({
      embeds: [embed],
      components: totalPages > 1 ? [createQueuePaginationRow(page, totalPages)] : [],
    });
  },
};

const nowPlayingCommand = {
  data: new SlashCommandBuilder()
    .setName('nowplaying')
    .setDescription('Show the interactive Now Playing card with playback buttons'),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction, { requireSameVC: false });
    if (!queue) return;

    await cleanupNowPlayingMessage(queue);

    const reply = await interaction.reply({
      embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
      components: createPlayerControls(queue),
      fetchReply: true,
    });

    queue.metadata.nowPlayingMessage = reply;
  },
};

const removeCommand = {
  data: new SlashCommandBuilder()
    .setName('remove')
    .setDescription('Remove a specific track from the queue')
    .addIntegerOption((opt) =>
      opt
        .setName('position')
        .setDescription('Track number from /queue')
        .setRequired(true)
        .setMinValue(1)
    ),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    const pos = interaction.options.getInteger('position', true);
    if (pos > queue.tracks.size) {
      return interaction.reply({
        embeds: [createErrorEmbed(`Queue only has **${queue.tracks.size}** upcoming tracks.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    const removed = queue.node.remove(pos - 1);
    await refreshNowPlayingMessage(queue);

    return interaction.reply({
      embeds: [
        createInfoEmbed(
          '🗑️ Track Removed',
          `Removed **${removed?.title || `#${pos}`}** from the queue.`,
          COLORS.PRIMARY
        ),
      ],
    });
  },
};

const clearCommand = {
  data: new SlashCommandBuilder()
    .setName('clear')
    .setDescription('Clear all upcoming tracks without stopping the current song'),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    const count = queue.tracks.size;
    queue.tracks.clear();
    await refreshNowPlayingMessage(queue);

    return interaction.reply({
      embeds: [
        createInfoEmbed(
          '🧹 Queue Cleared',
          `Removed **${count}** upcoming track${count === 1 ? '' : 's'}.`,
          COLORS.PRIMARY
        ),
      ],
    });
  },
};

const filterCommand = {
  data: new SlashCommandBuilder()
    .setName('filter')
    .setDescription('Toggle audio effects on the music')
    .addStringOption((opt) =>
      opt
        .setName('preset')
        .setDescription('Choose an audio filter')
        .setRequired(true)
        .addChoices(
          { name: '🔄 Off (Reset all filters)', value: 'off' },
          { name: '🔊 Bass Boost', value: 'bassboost' },
          { name: '⚡ Nightcore', value: 'nightcore' },
          { name: '🌆 Vaporwave', value: 'vaporwave' },
          { name: '🎧 8D Audio', value: '8D' },
          { name: '🎤 Karaoke', value: 'karaoke' }
        )
    ),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    const preset = interaction.options.getString('preset', true);
    await interaction.deferReply();

    if (preset === 'off') {
      await queue.filters.ffmpeg.setFilters(false);
      return interaction.editReply({
        embeds: [createInfoEmbed('🎛️ Filters Reset', 'All audio filters have been turned off.', COLORS.PRIMARY)],
      });
    }

    await queue.filters.ffmpeg.toggle([preset]);
    const active = queue.filters.ffmpeg.getFiltersEnabled();

    return interaction.editReply({
      embeds: [
        createInfoEmbed(
          '🎛️ Audio Filter Updated',
          active.length > 0
            ? `Active filters: **${active.join(', ')}**`
            : 'All audio filters are now off.',
          COLORS.PRIMARY
        ),
      ],
    });
  },
};

const helpCommand = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Show all Aura VC music commands and supported links'),
  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setTitle('🎧 Aura VC — Music Guide')
      .setDescription(
        'Play music from **YouTube, Spotify, SoundCloud, Apple Music, Vimeo, direct audio links**, or just type a song name!'
      )
      .addFields(
        {
          name: '▶️ Playback & VC',
          value: [
            '`/connect` • `/disconnect` — Join or leave your voice channel',
            '`/play <link or search>` — Play or queue a song/playlist',
            '`/pause` — Pause or resume',
            '`/skip [to]` — Skip current song or jump to a position',
            '`/previous` — Play the previous song',
            '`/stop` — Stop music and leave VC',
          ].join('\n'),
        },
        {
          name: '📜 Queue & Discovery',
          value: [
            '`/nowplaying` — Show interactive player card with buttons',
            '`/queue [page]` — View upcoming songs',
            '`/shuffle` — Shuffle the queue',
            '`/remove <number>` — Remove a song from queue',
            '`/clear` — Clear upcoming songs',
          ].join('\n'),
        },
        {
          name: '🎛️ Audio & Controls',
          value: [
            '`/volume <1-150>` — Adjust volume',
            '`/loop <off|track|queue|autoplay>` — Set repeat mode',
            '`/seek <time>` — Jump to timestamp (e.g. `1:30`)',
            '`/filter <preset>` — Bass Boost, Nightcore, Vaporwave, 8D, Karaoke',
          ].join('\n'),
        },
        {
          name: '🎙️ Join-to-Create VC',
          value: [
            '`/jtc set` — Set or auto-create a Join-to-Create voice channel',
            '`/jtc status` — View current Join-to-Create settings',
            '`/jtc disable` — Disable Join-to-Create',
          ].join('\n'),
        }
      )
      .setFooter({ text: 'Tip: Use the buttons under Now Playing for instant 1-click control!' })
      .setTimestamp();

    return interaction.reply({ embeds: [embed] });
  },
};

module.exports = [
  queueCommand,
  nowPlayingCommand,
  removeCommand,
  clearCommand,
  filterCommand,
  helpCommand,
];
