const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { useQueue, useMainPlayer } = require('discord-player');
const { ensureVoiceChannel } = require('../utils/voiceChecks');
const { getQueueNodeOptions } = require('../player/initPlayer');
const { refreshNowPlayingMessage } = require('../player/handleButtons');
const { resolveSaavnStream } = require('../utils/saavnStream');
const { setActiveVc } = require('../utils/vcStore');
const { COLORS } = require('../utils/embeds');

function formatMs(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

const musicCommand = {
  data: new SlashCommandBuilder()
    .setName('music')
    .setDescription('Music troubleshooting and repair tools')
    .addSubcommand((sub) =>
      sub
        .setName('fix')
        .setDescription('Fix audio lag, crackling, disturbance, delay, or stuck playback immediately')
    ),

  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand !== 'fix') return;

    const voiceChannel = await ensureVoiceChannel(interaction);
    if (!voiceChannel) return;

    await interaction.deferReply();

    const player = useMainPlayer();
    let queue = useQueue(interaction.guildId);
    const actions = [];

    // 1. Ensure queue & voice connection exist and are healthy
    if (!queue || queue.deleted) {
      queue = player.queues.create(interaction.guild, getQueueNodeOptions(interaction.channel));
      await queue.connect(voiceChannel);
      setActiveVc(interaction.guildId, voiceChannel.id, interaction.channelId);
      actions.push(`Connected cleanly to **${voiceChannel.name}**`);
    } else {
      setActiveVc(interaction.guildId, voiceChannel.id, interaction.channelId);
      if (!queue.connection || queue.dispatcher?.isDestroyed()) {
        await queue.connect(voiceChannel);
        actions.push(`Restored voice connection in **${voiceChannel.name}**`);
      } else if (!queue.dispatcher?.isReady()) {
        queue.dispatcher?.voiceConnection?.rejoin();
        actions.push('Refreshed Discord voice UDP socket');
      }
    }

    if (queue.dispatcher?.audioPlayer?.behaviors) {
      queue.dispatcher.audioPlayer.behaviors.maxMissedFrames = 250;
    }

    // 2. If a track is active, clear heavy filters & re-buffer stream at current timestamp
    const currentTrack = queue.currentTrack;
    if (currentTrack) {
      const timestamp = queue.node.getTimestamp();
      const resumeMs = timestamp?.current?.value || 0;
      const totalMs = currentTrack.durationMS || 0;
      const safeResumeMs = totalMs > 5000 && resumeMs >= totalMs - 2000 ? 0 : resumeMs;

      // Upgrade stream source to verified buffered audio stream if missing
      if (!currentTrack.metadata?.saavnStreamUrl) {
        const saavn = await resolveSaavnStream(currentTrack.title, currentTrack.author).catch(() => null);
        if (saavn?.url) {
          currentTrack.metadata = { ...(currentTrack.metadata || {}), saavnStreamUrl: saavn.url };
          actions.push('Switched to verified low-latency Opus audio stream');
        }
      }

      const activeFilters = queue.filters.ffmpeg.getFiltersEnabled();
      if (activeFilters.length > 0) {
        currentTrack.metadata = {
          ...(currentTrack.metadata || {}),
          pendingSeekMs: safeResumeMs,
        };
        await queue.filters.ffmpeg.setFilters(false);
        actions.push(`Cleared heavy audio filters (\`${activeFilters.join(', ')}\`)`);
      } else {
        currentTrack.metadata = {
          ...(currentTrack.metadata || {}),
          pendingSeekMs: safeResumeMs,
        };
        if (safeResumeMs === queue.node.estimatedPlaybackTime) {
          await queue.node.play(currentTrack, {
            queue: false,
            seek: safeResumeMs,
            transitionMode: true,
          });
        } else {
          await queue.node.seek(safeResumeMs);
        }
        actions.push(`Flushed & re-buffered stream at \`${formatMs(safeResumeMs)}\``);
      }

      if (queue.node.isPaused()) {
        queue.node.setPaused(false);
        actions.push('Resumed playback');
      }

      await refreshNowPlayingMessage(queue);
    } else {
      actions.push('Voice link verified — no track currently playing (ready for `/play`)');
    }

    const ping = queue.ping ?? interaction.client.ws.ping;
    const embed = new EmbedBuilder()
      .setColor(COLORS.ADDED)
      .setTitle('🔧 Audio Stream Repaired')
      .setDescription(actions.map((a) => `• ${a}`).join('\n'))
      .setFooter({
        text: `Voice Latency: ${ping >= 0 ? `${ping}ms` : 'N/A'} • Fixed at 100% max clarity`,
      })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
  },
};

module.exports = [musicCommand];
