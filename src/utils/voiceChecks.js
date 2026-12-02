const { MessageFlags } = require('discord.js');
const { useQueue } = require('discord-player');
const { createErrorEmbed } = require('./embeds');

/**
 * Ensures the user is in a voice channel (and matches the bot's VC if connected).
 * Returns { voiceChannel } or null (after replying with a friendly error).
 */
async function ensureVoiceChannel(interaction) {
  const voiceChannel = interaction.member?.voice?.channel;
  if (!voiceChannel) {
    await interaction.reply({
      embeds: [createErrorEmbed('Join a **voice channel** first so I know where to play!')],
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }

  const botChannel = interaction.guild.members.me?.voice?.channel;
  if (botChannel && botChannel.id !== voiceChannel.id) {
    await interaction.reply({
      embeds: [createErrorEmbed(`I am already playing in **${botChannel.name}**. Join me there!`)],
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }

  return voiceChannel;
}

/**
 * Ensures an active queue with a playing track exists, and optionally checks VC match.
 */
async function ensureActiveQueue(interaction, { requireSameVC = true } = {}) {
  const queue = useQueue(interaction.guildId);
  if (!queue || !queue.currentTrack) {
    await interaction.reply({
      embeds: [createErrorEmbed('Nothing is playing right now. Use `/play` to start!')],
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }

  if (requireSameVC) {
    const vc = await ensureVoiceChannel(interaction);
    if (!vc) return null;
  }

  return queue;
}

module.exports = {
  ensureVoiceChannel,
  ensureActiveQueue,
};
