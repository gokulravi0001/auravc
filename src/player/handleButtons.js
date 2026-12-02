const { MessageFlags } = require('discord.js');
const { QueueRepeatMode } = require('discord-player');
const { CONTROL_IDS, createPlayerControls, createQueuePaginationRow } = require('../utils/controls');
const {
  createNowPlayingEmbed,
  createQueueEmbed,
  createInfoEmbed,
  getRepeatLabel,
  COLORS,
} = require('../utils/embeds');
const { ensureActiveQueue } = require('../utils/voiceChecks');
const { cleanupNowPlayingMessage } = require('./initPlayer');

const LOOP_CYCLE = [
  QueueRepeatMode.OFF,
  QueueRepeatMode.TRACK,
  QueueRepeatMode.QUEUE,
  QueueRepeatMode.AUTOPLAY,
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

  // Queue peek button can be clicked by anyone in the server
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
      const nextMode = LOOP_CYCLE[(currentIdx + 1) % LOOP_CYCLE.length];
      queue.setRepeatMode(nextMode);
      await interaction.update({
        embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
        components: createPlayerControls(queue),
      });
      return;
    }

    case CONTROL_IDS.STOP: {
      await cleanupNowPlayingMessage(queue);
      queue.delete();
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

    case CONTROL_IDS.VOL_DOWN: {
      const nextVol = Math.max(0, queue.node.volume - 10);
      queue.node.setVolume(nextVol);
      await interaction.update({
        embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
        components: createPlayerControls(queue),
      });
      return;
    }

    case CONTROL_IDS.VOL_UP: {
      const nextVol = Math.min(150, queue.node.volume + 10);
      queue.node.setVolume(nextVol);
      await interaction.update({
        embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
        components: createPlayerControls(queue),
      });
      return;
    }

    case CONTROL_IDS.SHUFFLE: {
      queue.tracks.shuffle();
      await interaction.update({
        embeds: [createNowPlayingEmbed(queue, queue.currentTrack)],
        components: createPlayerControls(queue),
      });
      return;
    }

    case CONTROL_IDS.REFRESH: {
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
