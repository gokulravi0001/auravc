const { ChannelType, PermissionFlagsBits } = require('discord.js');
const {
  getGuildJtc,
  addTempChannel,
  isTempChannel,
  removeTempChannel,
} = require('../utils/jtcStore');
const { createInfoEmbed, COLORS } = require('../utils/embeds');

function formatChannelName(template, member) {
  const base = (template || "{user}'s VC").replace(/\{user\}/gi, member.displayName);
  return base.slice(0, 100);
}

/**
 * Handles users joining the Join-to-Create hub and leaving empty temp VCs.
 */
async function handleVoiceStateUpdate(oldState, newState) {
  const guild = newState.guild || oldState.guild;
  if (!guild) return;

  // 1. Clean up empty temporary VC when someone leaves or switches channels
  if (oldState.channelId && oldState.channelId !== newState.channelId) {
    if (isTempChannel(oldState.channelId)) {
      const oldChannel = oldState.channel;
      if (!oldChannel || oldChannel.members.size === 0) {
        removeTempChannel(oldState.channelId);
        if (oldChannel) {
          await oldChannel.delete('Join-to-Create temporary VC is empty').catch(() => {});
        }
      }
    }
  }

  // 2. Create a temporary VC when a user joins the configured JTC hub
  if (newState.channelId && newState.channelId !== oldState.channelId) {
    const member = newState.member;
    if (!member || member.user.bot) return;

    const config = getGuildJtc(guild.id);
    if (!config || newState.channelId !== config.channelId) return;

    const hubChannel = newState.channel;
    const parentId = config.categoryId || hubChannel?.parentId || null;
    const channelName = formatChannelName(config.nameTemplate, member);

    try {
      const tempChannel = await guild.channels.create({
        name: channelName,
        type: ChannelType.GuildVoice,
        parent: parentId,
        userLimit: config.userLimit || 0,
        permissionOverwrites: [
          {
            id: member.id,
            allow: [
              PermissionFlagsBits.ManageChannels,
              PermissionFlagsBits.MoveMembers,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.Speak,
            ],
          },
        ],
        reason: `Join-to-Create VC for ${member.user.tag}`,
      });

      addTempChannel(tempChannel.id, member.id, guild.id);
      await member.voice.setChannel(tempChannel).catch(async () => {
        // If moving the user failed (e.g. they disconnected mid-creation), clean up
        removeTempChannel(tempChannel.id);
        await tempChannel.delete('Failed to move creator into temp VC').catch(() => {});
      });

      await tempChannel
        .send({
          embeds: [
            createInfoEmbed(
              '🎙️ Your Voice Channel is Ready',
              `Welcome ${member}! You have **Manage Channel** permissions here (rename, set user limit, or lock it).\nThis channel will automatically delete when everyone leaves.`,
              COLORS.PRIMARY
            ),
          ],
        })
        .catch(() => {});
    } catch (err) {
      console.error('[JTC Create Error]', err.message);
    }
  }
}

module.exports = {
  handleVoiceStateUpdate,
};
