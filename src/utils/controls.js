const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { QueueRepeatMode } = require('discord-player');

const CONTROL_IDS = {
  PREV: 'music_prev',
  PAUSE_RESUME: 'music_pause_resume',
  SKIP: 'music_skip',
  LOOP: 'music_loop',
  STOP: 'music_stop',
  VOL_DOWN: 'music_vol_down',
  VOL_UP: 'music_vol_up',
  SHUFFLE: 'music_shuffle',
  QUEUE: 'music_queue',
  REFRESH: 'music_refresh',
};

function createPlayerControls(queue) {
  const isPaused = queue.node.isPaused();
  const hasHistory = queue.history.previousTrack !== null;
  const loopActive = queue.repeatMode !== QueueRepeatMode.OFF;

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.PREV)
      .setEmoji('⏮️')
      .setLabel('Prev')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!hasHistory),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.PAUSE_RESUME)
      .setEmoji(isPaused ? '▶️' : '⏸️')
      .setLabel(isPaused ? 'Resume' : 'Pause')
      .setStyle(isPaused ? ButtonStyle.Success : ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.SKIP)
      .setEmoji('⏭️')
      .setLabel('Skip')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.LOOP)
      .setEmoji('🔁')
      .setLabel('Loop')
      .setStyle(loopActive ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.STOP)
      .setEmoji('⏹️')
      .setLabel('Stop')
      .setStyle(ButtonStyle.Danger)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.VOL_DOWN)
      .setEmoji('🔉')
      .setLabel('-10%')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.VOL_UP)
      .setEmoji('🔊')
      .setLabel('+10%')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.SHUFFLE)
      .setEmoji('🔀')
      .setLabel('Shuffle')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(queue.tracks.size < 2),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.QUEUE)
      .setEmoji('📜')
      .setLabel('Queue')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CONTROL_IDS.REFRESH)
      .setEmoji('🔄')
      .setLabel('Refresh')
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
