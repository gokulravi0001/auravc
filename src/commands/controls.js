const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { QueueRepeatMode, useMainPlayer, useQueue, getVoiceConnection } = require('discord-player');
const {
  createInfoEmbed,
  createErrorEmbed,
  getRepeatLabel,
  COLORS,
} = require('../utils/embeds');
const { ensureVoiceChannel, ensureActiveQueue } = require('../utils/voiceChecks');
const { cleanupNowPlayingMessage, getQueueNodeOptions } = require('../player/initPlayer');
const { refreshNowPlayingMessage } = require('../player/handleButtons');
const { setActiveVc, removeActiveVc } = require('../utils/vcStore');

function parseTimestampToMs(input) {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10) * 1000;
  }

  const parts = trimmed.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some(Number.isNaN) || parts.length < 2 || parts.length > 3) {
    return null;
  }

  if (parts.length === 2) {
    return (parts[0] * 60 + parts[1]) * 1000;
  }
  return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
}

const pauseCommand = {
  data: new SlashCommandBuilder()
    .setName('pause')
    .setDescription('Pause or resume the current track'),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    const nextPaused = !queue.node.isPaused();
    queue.node.setPaused(nextPaused);
    await refreshNowPlayingMessage(queue);

    return interaction.reply({
      embeds: [
        createInfoEmbed(
          nextPaused ? '⏸️ Paused' : '▶️ Resumed',
          `${nextPaused ? 'Paused' : 'Resumed'} **${queue.currentTrack.title}**.`,
          nextPaused ? COLORS.PAUSED : COLORS.PLAYING
        ),
      ],
    });
  },
};

const skipCommand = {
  data: new SlashCommandBuilder()
    .setName('skip')
    .setDescription('Skip the current track or jump to a specific track in the queue')
    .addIntegerOption((opt) =>
      opt
        .setName('to')
        .setDescription('Optional queue position to jump to')
        .setMinValue(1)
    ),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    const targetPos = interaction.options.getInteger('to');
    const current = queue.currentTrack;

    if (targetPos) {
      if (targetPos > queue.tracks.size) {
        return interaction.reply({
          embeds: [
            createErrorEmbed(`Queue only has **${queue.tracks.size}** upcoming tracks.`),
          ],
          flags: MessageFlags.Ephemeral,
        });
      }
      const targetTrack = queue.tracks.at(targetPos - 1);
      queue.node.skipTo(targetTrack);
      return interaction.reply({
        embeds: [
          createInfoEmbed(
            '⏭️ Jumped to Track',
            `Skipped to **#${targetPos}: ${targetTrack.title}**.`,
            COLORS.PRIMARY
          ),
        ],
      });
    }

    queue.node.skip();
    return interaction.reply({
      embeds: [
        createInfoEmbed('⏭️ Track Skipped', `Skipped **${current.title}**.`, COLORS.PRIMARY),
      ],
    });
  },
};

const stopCommand = {
  data: new SlashCommandBuilder()
    .setName('stop')
    .setDescription('Stop playback and clear the queue (stays in voice channel)'),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    await cleanupNowPlayingMessage(queue);
    if (queue.metadata) queue.metadata.suppressEmptyNotice = true;
    queue.node.stop(false);

    return interaction.reply({
      embeds: [
        createInfoEmbed(
          '⏹️ Playback Stopped',
          'Stopped playback and cleared the queue. Use `/disconnect` when you want me to leave.',
          COLORS.PRIMARY
        ),
      ],
    });
  },
};

const previousCommand = {
  data: new SlashCommandBuilder()
    .setName('previous')
    .setDescription('Play the previous track'),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    if (!queue.history.previousTrack) {
      return interaction.reply({
        embeds: [createErrorEmbed('There is no previous track in history yet.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply();
    await queue.history.previous();
    return interaction.editReply({
      embeds: [
        createInfoEmbed('⏮️ Playing Previous Track', 'Returning to the previous song.', COLORS.PRIMARY),
      ],
    });
  },
};

const loopCommand = {
  data: new SlashCommandBuilder()
    .setName('loop')
    .setDescription('Set the repeat/loop mode')
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setDescription('Choose loop mode')
        .setRequired(true)
        .addChoices(
          { name: '➡️ Off', value: 'off' },
          { name: '🔂 Track (repeat current song)', value: 'track' },
          { name: '🔁 Queue (repeat entire queue)', value: 'queue' },
          { name: '♾️ Autoplay (play related tracks)', value: 'autoplay' }
        )
    ),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    const modeMap = {
      off: QueueRepeatMode.OFF,
      track: QueueRepeatMode.TRACK,
      queue: QueueRepeatMode.QUEUE,
      autoplay: QueueRepeatMode.AUTOPLAY,
    };

    const chosen = interaction.options.getString('mode', true);
    const repeatMode = modeMap[chosen];
    queue.setRepeatMode(repeatMode);
    await refreshNowPlayingMessage(queue);

    return interaction.reply({
      embeds: [
        createInfoEmbed(
          '🔁 Loop Mode Updated',
          `Loop mode is now **${getRepeatLabel(repeatMode)}**.`,
          COLORS.PRIMARY
        ),
      ],
    });
  },
};

const shuffleCommand = {
  data: new SlashCommandBuilder()
    .setName('shuffle')
    .setDescription('Shuffle all upcoming tracks in the queue'),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    if (queue.tracks.size < 2) {
      return interaction.reply({
        embeds: [createErrorEmbed('Need at least **2 upcoming tracks** in the queue to shuffle.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    queue.tracks.shuffle();
    await refreshNowPlayingMessage(queue);

    return interaction.reply({
      embeds: [
        createInfoEmbed(
          '🔀 Queue Shuffled',
          `Shuffled **${queue.tracks.size}** upcoming tracks.`,
          COLORS.PRIMARY
        ),
      ],
    });
  },
};

const seekCommand = {
  data: new SlashCommandBuilder()
    .setName('seek')
    .setDescription('Jump to a specific timestamp in the current track')
    .addStringOption((opt) =>
      opt
        .setName('time')
        .setDescription('Timestamp like 1:30, 0:45, or seconds (e.g. 90)')
        .setRequired(true)
    ),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    const raw = interaction.options.getString('time', true);
    const ms = parseTimestampToMs(raw);
    if (ms === null || ms < 0) {
      return interaction.reply({
        embeds: [createErrorEmbed('Invalid time format. Try `1:30` or `90`.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    const totalMs = queue.currentTrack.durationMS;
    if (totalMs > 0 && ms >= totalMs) {
      return interaction.reply({
        embeds: [
          createErrorEmbed(`Cannot seek past the track duration (\`${queue.currentTrack.duration}\`).`),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    queue.currentTrack.metadata = {
      ...(queue.currentTrack.metadata || {}),
      pendingSeekMs: ms,
    };
    await queue.node.seek(ms);
    await refreshNowPlayingMessage(queue);

    return interaction.reply({
      embeds: [
        createInfoEmbed('⏩ Seeked', `Jumped to \`${raw}\` in **${queue.currentTrack.title}**.`, COLORS.PRIMARY),
      ],
    });
  },
};

const connectCommand = {
  data: new SlashCommandBuilder()
    .setName('connect')
    .setDescription('Join your current voice channel'),
  async execute(interaction) {
    const voiceChannel = await ensureVoiceChannel(interaction);
    if (!voiceChannel) return;

    const botChannelId = interaction.guild.members.me?.voice?.channelId;
    if (botChannelId === voiceChannel.id) {
      return interaction.reply({
        embeds: [
          createInfoEmbed(
            '🔊 Already Connected',
            `I'm already in **${voiceChannel.name}**. Use \`/play\` to start music!`,
            COLORS.INFO
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    const player = useMainPlayer();
    const existing = useQueue(interaction.guildId);
    const queue =
      existing && !existing.deleted
        ? existing
        : player.queues.create(interaction.guild, getQueueNodeOptions(interaction.channel));

    queue.metadata = {
      ...(queue.metadata || {}),
      channel: interaction.channel,
    };

    setActiveVc(interaction.guildId, voiceChannel.id, interaction.channelId);

    if (!queue.connection) {
      await queue.connect(voiceChannel);
    }

    return interaction.reply({
      embeds: [
        createInfoEmbed(
          '🔊 Connected',
          `Joined **${voiceChannel.name}**! I'll stay here 24/7 until you run \`/disconnect\`.`,
          COLORS.ADDED
        ),
      ],
    });
  },
};

const disconnectCommand = {
  data: new SlashCommandBuilder()
    .setName('disconnect')
    .setDescription('Disconnect from the voice channel and clear the queue'),
  async execute(interaction) {
    const botChannel = interaction.guild.members.me?.voice?.channel;
    if (!botChannel) {
      removeActiveVc(interaction.guildId);
      return interaction.reply({
        embeds: [createErrorEmbed('I am not connected to any voice channel.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    const voiceChannel = await ensureVoiceChannel(interaction);
    if (!voiceChannel) return;

    removeActiveVc(interaction.guildId);

    const queue = useQueue(interaction.guildId);
    if (queue) {
      await cleanupNowPlayingMessage(queue);
      queue.delete();
    }

    const voiceConn = getVoiceConnection(interaction.guildId);
    if (voiceConn) {
      voiceConn.destroy();
    }

    return interaction.reply({
      embeds: [
        createInfoEmbed(
          '👋 Disconnected',
          `Left **${botChannel.name}**.`,
          COLORS.PRIMARY
        ),
      ],
    });
  },
};

const autoplayCommand = {
  data: new SlashCommandBuilder()
    .setName('autoplay')
    .setDescription('Toggle Autoplay to keep playing similar songs (never repeats the same song)')
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setDescription('Turn Autoplay on or off (leave blank to toggle)')
        .addChoices(
          { name: '♾️ On', value: 'on' },
          { name: '➡️ Off', value: 'off' }
        )
    ),
  async execute(interaction) {
    const queue = await ensureActiveQueue(interaction);
    if (!queue) return;

    const choice = interaction.options.getString('mode');
    const enable =
      choice === 'on'
        ? true
        : choice === 'off'
          ? false
          : queue.repeatMode !== QueueRepeatMode.AUTOPLAY;

    queue.setRepeatMode(enable ? QueueRepeatMode.AUTOPLAY : QueueRepeatMode.OFF);
    await refreshNowPlayingMessage(queue);

    return interaction.reply({
      embeds: [
        createInfoEmbed(
          enable ? '♾️ Autoplay Enabled' : '➡️ Autoplay Disabled',
          enable
            ? `After **${queue.currentTrack.title}** finishes, I'll automatically play similar songs without repeating.`
            : 'Autoplay has been turned off.',
          COLORS.PRIMARY
        ),
      ],
    });
  },
};

module.exports = [
  connectCommand,
  disconnectCommand,
  pauseCommand,
  skipCommand,
  stopCommand,
  previousCommand,
  loopCommand,
  autoplayCommand,
  shuffleCommand,
  seekCommand,
];
