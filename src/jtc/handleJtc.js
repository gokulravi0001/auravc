const { ChannelType, PermissionFlagsBits } = require('discord.js');
const {
  getGuildJtc,
  setGuildJtc,
  isGuildJtcDisabled,
  addTempChannel,
  getAllTempChannels,
  isTempChannel,
  removeTempChannel,
} = require('../utils/jtcStore');
const { buildJtcControlEmbed, buildJtcControlRows } = require('./jtcControls');

const creatingForUser = new Set();

function formatChannelName(template, member) {
  const base = (template || "{user}'s VC").replace(/\{user\}/gi, member.displayName);
  return base.slice(0, 100);
}

function recoverGuildJtcConfig(guild) {
  if (!guild || isGuildJtcDisabled(guild.id)) return null;
  const existing = getGuildJtc(guild.id);
  if (existing && guild.channels.cache.has(existing.channelId)) {
    return existing;
  }

  const hub = guild.channels.cache.find(
    (ch) =>
      ch.type === ChannelType.GuildVoice &&
      (ch.name === '➕ Join to Create' || ch.name.trim().toLowerCase() === 'join to create')
  );
  if (!hub) return existing || null;

  return setGuildJtc(guild.id, {
    channelId: hub.id,
    categoryId: hub.parentId || null,
    nameTemplate: existing?.nameTemplate || "{user}'s VC",
    userLimit: existing?.userLimit ?? 0,
  });
}

async function cleanupOrphanTempChannels(client) {
  const all = getAllTempChannels();
  for (const [channelId, meta] of Object.entries(all)) {
    const guild = client.guilds.cache.get(meta.guildId);
    if (!guild) continue;
    const ch = guild.channels.cache.get(channelId);
    if (!ch) {
      removeTempChannel(channelId);
      continue;
    }
    const humanCount = ch.members.filter((m) => !m.user.bot).size;
    if (humanCount === 0) {
      removeTempChannel(channelId);
      await ch.delete('Cleanup empty temporary VC after restart').catch(() => {});
    }
  }
}

function buildSafeOverwrites(guild, botMember, member, parentId) {
  const parent = parentId ? guild.channels.cache.get(parentId) : null;
  const basePerms = parent ? parent.permissionsFor(botMember) : botMember.permissions;
  const isAdmin = basePerms?.has(PermissionFlagsBits.Administrator);
  const canSetOverwrites = isAdmin || basePerms?.has(PermissionFlagsBits.ManageRoles);
  if (!canSetOverwrites) return [];

  const filterAllowed = (flags) => flags.filter((f) => isAdmin || basePerms?.has(f));

  const botAllow = filterAllowed([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.Connect,
    PermissionFlagsBits.Speak,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.MoveMembers,
    PermissionFlagsBits.ManageRoles,
  ]);

  const ownerAllow = filterAllowed([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.Connect,
    PermissionFlagsBits.Speak,
    PermissionFlagsBits.Stream,
    PermissionFlagsBits.UseVAD,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.MoveMembers,
  ]);

  const overwrites = [];
  if (botAllow.length > 0) {
    overwrites.push({ id: botMember.id, allow: botAllow });
  }
  if (ownerAllow.length > 0) {
    overwrites.push({ id: member.id, allow: ownerAllow });
  }
  return overwrites;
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
      const humanCount = oldChannel
        ? oldChannel.members.filter((m) => !m.user.bot).size
        : 0;
      if (!oldChannel || humanCount === 0) {
        removeTempChannel(oldState.channelId);
        if (oldChannel) {
          await oldChannel.delete('Join-to-Create temporary VC is empty').catch(() => {});
        }
      }
    }
  }

  // 2. Create a temporary VC when a user joins the configured (or recovered) JTC hub
  if (newState.channelId && newState.channelId !== oldState.channelId) {
    const member = newState.member;
    if (!member || member.user.bot) return;

    const config = getGuildJtc(guild.id) || recoverGuildJtcConfig(guild);
    if (!config || newState.channelId !== config.channelId) return;

    const lockKey = `${guild.id}:${member.id}`;
    if (creatingForUser.has(lockKey)) return;
    creatingForUser.add(lockKey);

    try {
      const hubChannel = newState.channel;
      const parentId = config.categoryId || hubChannel?.parentId || null;
      const channelName = formatChannelName(config.nameTemplate, member);
      const botMember = guild.members.me;
      const permissionOverwrites = buildSafeOverwrites(guild, botMember, member, parentId);

      const createPayload = {
        name: channelName,
        type: ChannelType.GuildVoice,
        parent: parentId,
        userLimit: config.userLimit || 0,
        reason: `Join-to-Create VC for ${member.user.tag}`,
      };
      if (permissionOverwrites.length > 0) {
        createPayload.permissionOverwrites = permissionOverwrites;
      }

      let tempChannel;
      try {
        tempChannel = await guild.channels.create(createPayload);
      } catch (createErr) {
        // Fallback without overwrites if category/role hierarchy blocked ManageRoles
        if (createPayload.permissionOverwrites && createErr?.code === 50013) {
          delete createPayload.permissionOverwrites;
          tempChannel = await guild.channels.create(createPayload);
        } else {
          throw createErr;
        }
      }

      addTempChannel(tempChannel.id, member.id, guild.id);

      let moved = true;
      await member.voice.setChannel(tempChannel).catch(async () => {
        moved = false;
        removeTempChannel(tempChannel.id);
        await tempChannel.delete('Failed to move creator into temp VC').catch(() => {});
      });
      if (!moved) return;

      const panelMsg = await tempChannel
        .send({
          embeds: [buildJtcControlEmbed(tempChannel, member.id)],
          components: buildJtcControlRows(tempChannel),
        })
        .catch((err) => {
          console.warn('[JTC Control Panel Send Error]', err.message);
          return null;
        });

      if (panelMsg) {
        addTempChannel(tempChannel.id, member.id, guild.id, {
          panelMessageId: panelMsg.id,
        });
      }
    } catch (err) {
      console.error('[JTC Create Error]', err.message);
    } finally {
      creatingForUser.delete(lockKey);
    }
  }
}

module.exports = {
  handleVoiceStateUpdate,
  recoverGuildJtcConfig,
  cleanupOrphanTempChannels,
};
