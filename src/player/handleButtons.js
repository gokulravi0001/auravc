const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { QueueRepeatMode } = require('discord-player');
const { CONTROL_IDS, createPlayerControls, createQueuePaginationRow } = require('../utils/controls');
const {
  createNowPlayingEmbed,
  createQueueEmbed,
  createCommandsEmbed,
  createInfoEmbed,
  COLORS,
} = require('../utils/embeds');
const { ensureActiveQueue } = require('../utils/voiceChecks');
const { cleanupNowPlayingMessage } = require('./initPlayer');
const { resolveSaavnStream } = require('../utils/saavnStream');

const LOOP_CYCLE = [
  QueueRepeatMode.OFF,
  QueueRepeatMode.TRACK,
  QueueRepeatMode.QUEUE,
];

async function refreshNowPlayingMessage(queue) {
  const msg = queue.metadata?.nowPlayingMessage;
  if (!msg || !queue.currentTrack) return;

  await msg
    .edit({
      embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
      components: createPlayerControls(queue),
    })
    .catch(() => {});
}

async function handleMusicButton(interaction) {
  const { customId } = interaction;

  // Handle queue pagination buttons
  if (customId.startsWith('queue_page_')) {
    const queue = await ensureActiveQueue(interaction, { requireSameVC: false });
    if (!queue) return;

    const requestedPage = Number.parseInt(customId.replace('queue_page_', ''), 10) || 1;
    const { embed, page, totalPages } = createQueueEmbed(queue, requestedPage);
    return interaction.update({
      embeds: [embed],
      components: totalPages > 1 ? [createQueuePaginationRow(page, totalPages)] : [],
    });
  }

  // Queue & Commands peek buttons can be clicked by anyone in the server
  if (customId === CONTROL_IDS.COMMANDS) {
    return interaction.reply({
      embeds: [createCommandsEmbed()],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (customId === CONTROL_IDS.QUEUE) {
    const queue = await ensureActiveQueue(interaction, { requireSameVC: false });
    if (!queue) return;

    const { embed, page, totalPages } = createQueueEmbed(queue, 1);
    return interaction.reply({
      embeds: [embed],
      components: totalPages > 1 ? [createQueuePaginationRow(page, totalPages)] : [],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (customId === CONTROL_IDS.DOWNLOAD) {
    const queue = await ensureActiveQueue(interaction, { requireSameVC: false });
    if (!queue) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const track = queue.currentTrack;

    let downloadUrl = track.metadata?.saavnStreamUrl || null;
    let label = 'Download Audio (320kbps MP4)';

    if (!downloadUrl) {
      const saavn = await resolveSaavnStream(track.title, track.author).catch(() => null);
      if (saavn?.url) {
        downloadUrl = saavn.url;
      } else {
        downloadUrl = track.url;
        label = 'Open Track Source Link';
      }
    }

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(label)
        .setEmoji('⬇️')
        .setURL(downloadUrl)
    );

    return interaction.editReply({
      embeds: [
        createInfoEmbed(
          '⬇️ Download Track',
          `**${track.title}**\nby ${track.author || 'Unknown Artist'}`,
          COLORS.PRIMARY
        ),
      ],
      components: [row],
    });
  }

  // All playback controls require being in the same voice channel
  const queue = await ensureActiveQueue(interaction, { requireSameVC: true });
  if (!queue) return;

  switch (customId) {
    case CONTROL_IDS.PREV: {
      if (!queue.history.previousTrack) {
        return interaction.reply({
          embeds: [createInfoEmbed('⏮️ No Previous Track', 'There is no track in history yet.')],
          flags: MessageFlags.Ephemeral,
        });
      }
      await interaction.deferUpdate();
      await queue.history.previous();
      return;
    }

    case CONTROL_IDS.PAUSE_RESUME: {
      const paused = queue.node.isPaused();
      queue.node.setPaused(!paused);
      await interaction.update({
        embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
        components: createPlayerControls(queue),
      });
      return;
    }

    case CONTROL_IDS.SKIP: {
      const skipped = queue.currentTrack;
      queue.node.skip();
      return interaction.reply({
        embeds: [
          createInfoEmbed('⏭️ Track Skipped', `Skipped **${skipped.title}**.`, COLORS.PRIMARY),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    case CONTROL_IDS.LOOP: {
      const currentIdx = LOOP_CYCLE.indexOf(queue.repeatMode);
      const nextMode = currentIdx === -1 ? QueueRepeatMode.TRACK : LOOP_CYCLE[(currentIdx + 1) % LOOP_CYCLE.length];
      queue.setRepeatMode(nextMode);
      await interaction.update({
        embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
        components: createPlayerControls(queue),
      });
      return;
    }

    case CONTROL_IDS.AUTOPLAY: {
      const nextMode =
        queue.repeatMode === QueueRepeatMode.AUTOPLAY
          ? QueueRepeatMode.OFF
          : QueueRepeatMode.AUTOPLAY;
      queue.setRepeatMode(nextMode);
      await interaction.update({
        embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
        components: createPlayerControls(queue),
      });
      return;
    }

    case CONTROL_IDS.STOP: {
      await cleanupNowPlayingMessage(queue);
      if (queue.metadata) queue.metadata.suppressEmptyNotice = true;
      queue.node.stop(false);
      return interaction.reply({
        embeds: [
          createInfoEmbed(
            '⏹️ Playback Stopped',
            `Stopped by ${interaction.user} and cleared the queue.`,
            COLORS.PRIMARY
          ),
        ],
      });
    }

    case CONTROL_IDS.SHUFFLE: {
      queue.tracks.shuffle();
      await interaction.update({
        embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
        components: createPlayerControls(queue),
      });
      return;
    }

    default:
      return;
  }
}

module.exports = {
  handleMusicButton,
  refreshNowPlayingMessage,
};
