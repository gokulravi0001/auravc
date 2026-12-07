const { MessageFlags, ActionRowBuilder, ButtonBuilder } = require('discord.js');
const { useQueue } = require('discord-player');
const { createErrorEmbed, createInfoEmbed, COLORS } = require('./embeds');

async function resolveMemberVoiceChannel(interaction) {
  const guild = interaction.guild;
  if (!guild) return null;

  let channel =
    interaction.member?.voice?.channel ||
    guild.voiceStates.cache.get(interaction.user.id)?.channel ||
    null;

  if (!channel) {
    const freshMember = await guild.members.fetch(interaction.user.id).catch(() => null);
    channel = freshMember?.voice?.channel || null;
  }

  return channel;
}

function resolveBotVoiceChannel(guild, queue) {
  return (
    guild.members.me?.voice?.channel ||
    guild.voiceStates.cache.get(guild.client.user.id)?.channel ||
    queue?.channel ||
    null
  );
}

/**
 * Disables buttons on an expired Now Playing message so users don't keep clicking stale controls.
 */
async function disableMessageButtons(message) {
  if (!message?.editable || !message.components?.length) return;

  const disabledRows = message.components.map((row) =>
    new ActionRowBuilder().addComponents(
      row.components.map((comp) => ButtonBuilder.from(comp).setDisabled(true))
    )
  );

  await message.edit({ components: disabledRows }).catch(() => {});
}

/**
 * Ensures the user is in a voice channel (and matches the bot's VC if connected).
 * Any member in the same VC can control playback.
 */
async function ensureVoiceChannel(interaction, queue = null) {
  const voiceChannel = await resolveMemberVoiceChannel(interaction);
  if (!voiceChannel) {
    await interaction.reply({
      embeds: [createErrorEmbed('Join a **voice channel** first so I know where to play!')],
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }

  const botChannel = resolveBotVoiceChannel(interaction.guild, queue);
  if (botChannel && botChannel.id !== voiceChannel.id) {
    await interaction.reply({
      embeds: [createErrorEmbed(`I am already in **${botChannel.name}**. Join me there!`)],
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }

  return voiceChannel;
}

/**
 * Ensures an active queue with a track exists, and optionally checks VC match.
 */
async function ensureActiveQueue(interaction, { requireSameVC = true } = {}) {
  const queue = useQueue(interaction.guildId);

  // If queue exists and still has queued tracks (e.g. transitioning between songs),
  // never mark the player card expired.
  if (queue && !queue.deleted && !queue.currentTrack) {
    const transitioning =
      queue.tracks.size > 0 || queue.node.isPlaying() || queue.repeatMode !== 0;

    if (transitioning) {
      if (
        interaction.customId === 'music_queue' ||
        interaction.customId?.startsWith('queue_page_')
      ) {
        return queue;
      }

      await interaction.reply({
        embeds: [
          createInfoEmbed(
            '⏳ Loading Next Track',
            'Switching to the next song in the queue — try again in a second!',
            COLORS.INFO
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return null;
    }
  }

  if (!queue || queue.deleted || !queue.currentTrack) {
    if (interaction.isButton?.() && interaction.message) {
      await interaction.reply({
        embeds: [
          createInfoEmbed(
            '⏹️ Session Expired',
            'This player card is from an older session (stopped or restarted). Use `/play` to start!',
            COLORS.INFO
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      await disableMessageButtons(interaction.message);
      return null;
    }

    await interaction.reply({
      embeds: [createErrorEmbed('Nothing is playing right now. Use `/play` to start!')],
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }

  if (requireSameVC) {
    const vc = await ensureVoiceChannel(interaction, queue);
    if (!vc) return null;
  }

  return queue;
}

module.exports = {
  ensureVoiceChannel,
  ensureActiveQueue,
  disableMessageButtons,
};
