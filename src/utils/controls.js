const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { QueueRepeatMode } = require('discord-player');

const CONTROL_IDS = {
  PREV: 'music_prev',
  PAUSE_RESUME: 'music_pause_resume',
  SKIP: 'music_skip',
  LOOP: 'music_loop',
  STOP: 'music_stop',
  AUTOPLAY: 'music_autoplay',
  DOWNLOAD: 'music_download',
  SHUFFLE: 'music_shuffle',
  QUEUE: 'music_queue',
  COMMANDS: 'music_commands',
};

function createPlayerControls(queue) {
  const isPaused = queue.node.isPaused();
  const hasHistory = queue.history.previousTrack !== null;
  const loopActive =
    queue.repeatMode === QueueRepeatMode.TRACK || queue.repeatMode === QueueRepeatMode.QUEUE;
  const autoplayActive = queue.repeatMode === QueueRepeatMode.AUTOPLAY;

  // Compact icon-only rows stay aligned cleanly on both desktop and mobile
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.PREV)
      .setEmoji('⏮️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!hasHistory),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.PAUSE_RESUME)
      .setEmoji(isPaused ? '▶️' : '⏸️')
      .setStyle(isPaused ? ButtonStyle.Success : ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.SKIP)
      .setEmoji('⏭️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.LOOP)
      .setEmoji('🔁')
      .setStyle(loopActive ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.STOP)
      .setEmoji('⏹️')
      .setStyle(ButtonStyle.Danger)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.AUTOPLAY)
      .setEmoji('♾️')
      .setStyle(autoplayActive ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.DOWNLOAD)
      .setEmoji('⬇️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.SHUFFLE)
      .setEmoji('🔀')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(queue.tracks.size < 2),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.QUEUE)
      .setEmoji('📜')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.COMMANDS)
      .setEmoji('❔')
      .setStyle(ButtonStyle.Secondary)
  );

  return [row1, row2];
}

function createQueuePaginationRow(page, totalPages) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`queue_page_${page - 1}`)
      .setEmoji('⬅️')
      .setLabel('Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId(`queue_page_${page + 1}`)
      .setEmoji('➡️')
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= totalPages)
  );
}

module.exports = {
  CONTROL_IDS,
  createPlayerControls,
  createQueuePaginationRow,
};
