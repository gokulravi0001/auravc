const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const { COLORS, createErrorEmbed, createInfoEmbed } = require('../utils/embeds');
const {
  addTempChannel,
  getTempChannel,
  removeTempChannel,
  updateTempChannel,
} = require('../utils/jtcStore');

function readChannelAccessFlags(voiceChannel, fallback = {}) {
  const everyoneOverwrite = voiceChannel.permissionOverwrites.cache.get(voiceChannel.guild.id);
  const isLocked = everyoneOverwrite?.deny?.has(PermissionFlagsBits.Connect) ?? Boolean(fallback.locked);
  const isHidden =
    everyoneOverwrite?.deny?.has(PermissionFlagsBits.ViewChannel) ?? Boolean(fallback.hidden);
  return { isLocked, isHidden };
}

function buildJtcControlEmbed(voiceChannel, ownerId, fallback = {}) {
  const { isLocked, isHidden } = readChannelAccessFlags(voiceChannel, fallback);
  const limitLabel = voiceChannel.userLimit > 0 ? `${voiceChannel.userLimit} users` : 'Unlimited';
  const bitrateLabel = `${Math.round((voiceChannel.bitrate || 64_000) / 1000)} kbps`;

  return new EmbedBuilder()
    .setColor(COLORS.PRIMARY)
    .setTitle('🎛️ Voice Channel Control Panel')
    .setDescription(
      `Welcome <@${ownerId}>! This is your temporary voice channel — use the controls below to lock, hide, rename, set limits, or manage members.`
    )
    .addFields(
      { name: '👑 Owner', value: `<@${ownerId}>`, inline: true },
      { name: '🔒 Access', value: isLocked ? '🔒 Locked' : '🔓 Unlocked', inline: true },
      { name: '👁️ Visibility', value: isHidden ? '🙈 Hidden' : '👁️ Visible', inline: true },
      { name: '👥 User Limit', value: limitLabel, inline: true },
      { name: '📶 Bitrate', value: bitrateLabel, inline: true },
      { name: '🗑️ Auto-Delete', value: 'When empty', inline: true }
    )
    .setFooter({
      text: `Channel ID: ${voiceChannel.id} • Click Claim if the owner leaves`,
    })
    .setTimestamp();
}

function buildJtcControlRows(voiceChannel, fallback = {}) {
  const { isLocked, isHidden } = readChannelAccessFlags(voiceChannel, fallback);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('jtc_lock')
      .setLabel(isLocked ? 'Unlock' : 'Lock')
      .setEmoji(isLocked ? '🔓' : '🔒')
      .setStyle(isLocked ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('jtc_hide')
      .setLabel(isHidden ? 'Unhide' : 'Hide')
      .setEmoji(isHidden ? '👁️' : '🙈')
      .setStyle(isHidden ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('jtc_rename')
      .setLabel('Rename')
      .setEmoji('✏️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('jtc_limit')
      .setLabel('Limit')
      .setEmoji('👥')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('jtc_bitrate')
      .setLabel('Bitrate')
      .setEmoji('📶')
      .setStyle(ButtonStyle.Secondary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('jtc_permit')
      .setLabel('Permit')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('jtc_reject')
      .setLabel('Reject')
      .setEmoji('🚫')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('jtc_kick')
      .setLabel('Kick')
      .setEmoji('👢')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('jtc_transfer')
      .setLabel('Transfer')
      .setEmoji('🤝')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('jtc_claim')
      .setLabel('Claim')
      .setEmoji('👑')
      .setStyle(ButtonStyle.Primary)
  );

  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('jtc_delete')
      .setLabel('Delete VC')
      .setEmoji('🗑️')
      .setStyle(ButtonStyle.Danger)
  );

  return [row1, row2, row3];
}

function resolveTempRecordFromInteraction(interaction) {
  const channel = interaction.channel;
  if (!channel || channel.type !== ChannelType.GuildVoice) return null;

  let record = getTempChannel(channel.id);
  if (record) return record;

  // Recover ownership from the control panel embed after a host restart/disk wipe
  const embed = interaction.message?.embeds?.[0];
  const footerText = embed?.footer?.text || '';
  if (footerText.includes(`Channel ID: ${channel.id}`)) {
    const ownerField = embed?.fields?.find((f) => f.name?.includes('Owner'))?.value || '';
    const match = ownerField.match(/<@!?(\d+)>/);
    if (match?.[1]) {
      record = addTempChannel(channel.id, match[1], channel.guildId, {
        panelMessageId: interaction.message.id,
      });
      return record;
    }
  }

  return null;
}

async function refreshJtcPanel(voiceChannel, record, directMessage = null) {
  if (!voiceChannel || !record) return;
  const payload = {
    embeds: [buildJtcControlEmbed(voiceChannel, record.ownerId, record)],
    components: buildJtcControlRows(voiceChannel, record),
  };

  if (directMessage?.editable) {
    await directMessage.edit(payload).catch(() => {});
    return;
  }

  if (record.panelMessageId) {
    const panelMsg = await voiceChannel.messages.fetch(record.panelMessageId).catch(() => null);
    if (panelMsg?.editable) {
      await panelMsg.edit(payload).catch(() => {});
    }
  }
}

async function checkBotChannelPerms(interaction, channel, checks) {
  const me = interaction.guild.members.me;
  const perms = channel.permissionsFor(me);
  const missing = checks.filter((c) => !perms?.has(c.flag)).map((c) => c.name);
  if (missing.length > 0) {
    await interaction.reply({
      embeds: [
        createErrorEmbed(
          `I need the **${missing.join(', ')}** permission(s) in this VC to perform that action.`
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }
  return true;
}

function buildManageableOwnerOverwrite(channel, botMember) {
  const perms = channel.permissionsFor(botMember);
  const isAdmin = perms?.has(PermissionFlagsBits.Administrator);
  const keys = ['ViewChannel', 'Connect', 'Speak', 'ManageChannels', 'MoveMembers'];
  const overwrite = {};
  for (const key of keys) {
    if (isAdmin || perms?.has(PermissionFlagsBits[key])) {
      overwrite[key] = true;
    }
  }
  return overwrite;
}

async function handleJtcInteraction(interaction) {
  if (!interaction.guild || !interaction.channel) return;

  const channel = interaction.channel;
  const tempRecord = resolveTempRecordFromInteraction(interaction);
  if (!tempRecord) {
    if (interaction.isRepliable()) {
      await interaction.reply({
        embeds: [
          createErrorEmbed('This control panel is no longer linked to an active temporary VC.'),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }
    return;
  }

  const botMember = interaction.guild.members.me;

  // Claim works for non-owners currently in the VC when the owner has left
  if (interaction.isButton() && interaction.customId === 'jtc_claim') {
    const memberVcId = interaction.member?.voice?.channelId;
    if (memberVcId !== channel.id) {
      return interaction.reply({
        embeds: [createErrorEmbed('Join this voice channel first to claim ownership.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (tempRecord.ownerId === interaction.user.id) {
      return interaction.reply({
        embeds: [createInfoEmbed('👑 Already Owner', 'You already own this voice channel.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (channel.members.has(tempRecord.ownerId)) {
      return interaction.reply({
        embeds: [
          createErrorEmbed(
            `Current owner <@${tempRecord.ownerId}> is still inside this VC! Ask them to click **Transfer**.`
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    const updated = updateTempChannel(channel.id, { ownerId: interaction.user.id });
    if (channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ManageRoles)) {
      await channel.permissionOverwrites.delete(tempRecord.ownerId).catch(() => {});
      const overwrite = buildManageableOwnerOverwrite(channel, botMember);
      if (Object.keys(overwrite).length > 0) {
        await channel.permissionOverwrites.edit(interaction.user.id, overwrite).catch(() => {});
      }
    }

    await interaction.update({
      embeds: [buildJtcControlEmbed(channel, updated.ownerId, updated)],
      components: buildJtcControlRows(channel, updated),
    });
    return interaction.followUp({
      embeds: [
        createInfoEmbed(
          '👑 VC Claimed',
          `${interaction.user} is now the owner of **${channel.name}**!`,
          COLORS.ADDED
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  }

  // All other controls require being the VC owner (or server Administrator)
  const isOwner = tempRecord.ownerId === interaction.user.id;
  const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
  if (!isOwner && !isAdmin) {
    return interaction.reply({
      embeds: [
        createErrorEmbed(
          `Only the VC owner (<@${tempRecord.ownerId}>) can control this channel.\nIf they left, click **👑 Claim** while inside the VC.`
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  }

  // BUTTONS
  if (interaction.isButton()) {
    switch (interaction.customId) {
      case 'jtc_lock': {
        const ok = await checkBotChannelPerms(interaction, channel, [
          { flag: PermissionFlagsBits.ManageRoles, name: 'Manage Permissions (Manage Roles)' },
        ]);
        if (!ok) return;

        const { isLocked } = readChannelAccessFlags(channel, tempRecord);
        const nextLocked = !isLocked;

        if (nextLocked) {
          await channel.permissionOverwrites.edit(tempRecord.ownerId, {
            ViewChannel: true,
            Connect: true,
          }).catch(() => {});
          await channel.permissionOverwrites.edit(botMember.id, {
            ViewChannel: true,
            Connect: true,
          }).catch(() => {});
        }

        await channel.permissionOverwrites.edit(interaction.guild.id, {
          Connect: nextLocked ? false : null,
        });

        const updated = updateTempChannel(channel.id, { locked: nextLocked });
        return interaction.update({
          embeds: [buildJtcControlEmbed(channel, updated.ownerId, updated)],
          components: buildJtcControlRows(channel, updated),
        });
      }

      case 'jtc_hide': {
        const ok = await checkBotChannelPerms(interaction, channel, [
          { flag: PermissionFlagsBits.ManageRoles, name: 'Manage Permissions (Manage Roles)' },
        ]);
        if (!ok) return;

        const { isHidden } = readChannelAccessFlags(channel, tempRecord);
        const nextHidden = !isHidden;

        if (nextHidden) {
          await channel.permissionOverwrites.edit(tempRecord.ownerId, {
            ViewChannel: true,
            Connect: true,
          }).catch(() => {});
          await channel.permissionOverwrites.edit(botMember.id, {
            ViewChannel: true,
            Connect: true,
          }).catch(() => {});
        }

        await channel.permissionOverwrites.edit(interaction.guild.id, {
          ViewChannel: nextHidden ? false : null,
        });

        const updated = updateTempChannel(channel.id, { hidden: nextHidden });
        return interaction.update({
          embeds: [buildJtcControlEmbed(channel, updated.ownerId, updated)],
          components: buildJtcControlRows(channel, updated),
        });
      }

      case 'jtc_rename': {
        const ok = await checkBotChannelPerms(interaction, channel, [
          { flag: PermissionFlagsBits.ManageChannels, name: 'Manage Channels' },
        ]);
        if (!ok) return;

        const modal = new ModalBuilder()
          .setCustomId('jtc_modal_rename')
          .setTitle('Rename Voice Channel');
        const input = new TextInputBuilder()
          .setCustomId('jtc_input_name')
          .setLabel('New Voice Channel Name')
          .setStyle(TextInputStyle.Short)
          .setValue(channel.name.slice(0, 100))
          .setMinLength(1)
          .setMaxLength(100)
          .setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        return interaction.showModal(modal);
      }

      case 'jtc_limit': {
        const ok = await checkBotChannelPerms(interaction, channel, [
          { flag: PermissionFlagsBits.ManageChannels, name: 'Manage Channels' },
        ]);
        if (!ok) return;

        const modal = new ModalBuilder()
          .setCustomId('jtc_modal_limit')
          .setTitle('Set VC User Limit');
        const input = new TextInputBuilder()
          .setCustomId('jtc_input_limit')
          .setLabel('User limit (0 = unlimited, 1-99)')
          .setStyle(TextInputStyle.Short)
          .setValue(String(channel.userLimit || 0))
          .setMinLength(1)
          .setMaxLength(2)
          .setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        return interaction.showModal(modal);
      }

      case 'jtc_bitrate': {
        const ok = await checkBotChannelPerms(interaction, channel, [
          { flag: PermissionFlagsBits.ManageChannels, name: 'Manage Channels' },
        ]);
        if (!ok) return;

        const maxKbps = Math.floor((interaction.guild.maximumBitrate || 96_000) / 1000);
        const modal = new ModalBuilder()
          .setCustomId('jtc_modal_bitrate')
          .setTitle('Set VC Bitrate (kbps)');
        const input = new TextInputBuilder()
          .setCustomId('jtc_input_bitrate')
          .setLabel(`Bitrate in kbps (8-${maxKbps})`)
          .setStyle(TextInputStyle.Short)
          .setValue(String(Math.round((channel.bitrate || 64_000) / 1000)))
          .setMinLength(1)
          .setMaxLength(3)
          .setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        return interaction.showModal(modal);
      }

      case 'jtc_permit': {
        const ok = await checkBotChannelPerms(interaction, channel, [
          { flag: PermissionFlagsBits.ManageRoles, name: 'Manage Permissions (Manage Roles)' },
        ]);
        if (!ok) return;

        const select = new UserSelectMenuBuilder()
          .setCustomId('jtc_select_permit')
          .setPlaceholder('Choose member(s) allowed to view & join this VC')
          .setMinValues(1)
          .setMaxValues(5);

        return interaction.reply({
          content: '✅ Select who you want to **permit** into your voice channel:',
          components: [new ActionRowBuilder().addComponents(select)],
          flags: MessageFlags.Ephemeral,
        });
      }

      case 'jtc_reject': {
        const ok = await checkBotChannelPerms(interaction, channel, [
          { flag: PermissionFlagsBits.ManageRoles, name: 'Manage Permissions (Manage Roles)' },
        ]);
        if (!ok) return;

        const select = new UserSelectMenuBuilder()
          .setCustomId('jtc_select_reject')
          .setPlaceholder('Choose member(s) to block & disconnect from this VC')
          .setMinValues(1)
          .setMaxValues(5);

        return interaction.reply({
          content: '🚫 Select who you want to **reject/ban** from your voice channel:',
          components: [new ActionRowBuilder().addComponents(select)],
          flags: MessageFlags.Ephemeral,
        });
      }

      case 'jtc_kick': {
        const ok = await checkBotChannelPerms(interaction, channel, [
          { flag: PermissionFlagsBits.MoveMembers, name: 'Move Members' },
        ]);
        if (!ok) return;

        const select = new UserSelectMenuBuilder()
          .setCustomId('jtc_select_kick')
          .setPlaceholder('Choose member(s) to disconnect from this VC')
          .setMinValues(1)
          .setMaxValues(5);

        return interaction.reply({
          content: '👢 Select who you want to **disconnect** from this voice channel:',
          components: [new ActionRowBuilder().addComponents(select)],
          flags: MessageFlags.Ephemeral,
        });
      }

      case 'jtc_transfer': {
        const select = new UserSelectMenuBuilder()
          .setCustomId('jtc_select_transfer')
          .setPlaceholder('Choose the new owner for this voice channel')
          .setMinValues(1)
          .setMaxValues(1);

        return interaction.reply({
          content: '🤝 Select who should become the **new owner** of this VC:',
          components: [new ActionRowBuilder().addComponents(select)],
          flags: MessageFlags.Ephemeral,
        });
      }

      case 'jtc_delete': {
        const ok = await checkBotChannelPerms(interaction, channel, [
          { flag: PermissionFlagsBits.ManageChannels, name: 'Manage Channels' },
        ]);
        if (!ok) return;

        await interaction.reply({
          embeds: [createInfoEmbed('🗑️ Deleting VC', 'Removing your temporary voice channel...')],
          flags: MessageFlags.Ephemeral,
        });
        removeTempChannel(channel.id);
        await channel.delete(`Deleted by VC owner ${interaction.user.tag}`).catch(() => {});
        return;
      }

      default:
        return;
    }
  }

  // USER SELECT MENUS
  if (interaction.isUserSelectMenu()) {
    const selectedIds = interaction.values;

    if (interaction.customId === 'jtc_select_permit') {
      for (const userId of selectedIds) {
        await channel.permissionOverwrites.edit(userId, {
          ViewChannel: true,
          Connect: true,
          Speak: true,
        });
      }
      return interaction.update({
        content: '',
        embeds: [
          createInfoEmbed(
            '✅ Member(s) Permitted',
            `Granted VC access to ${selectedIds.map((id) => `<@${id}>`).join(', ')}.`,
            COLORS.ADDED
          ),
        ],
        components: [],
      });
    }

    if (interaction.customId === 'jtc_select_reject') {
      const affected = [];
      for (const userId of selectedIds) {
        if (userId === tempRecord.ownerId || userId === botMember.id) continue;
        await channel.permissionOverwrites.edit(userId, {
          ViewChannel: false,
          Connect: false,
        });
        const targetMember = channel.members.get(userId);
        if (targetMember) {
          await targetMember.voice.disconnect('Rejected by VC owner').catch(() => {});
        }
        affected.push(`<@${userId}>`);
      }

      return interaction.update({
        content: '',
        embeds: [
          createInfoEmbed(
            '🚫 Member(s) Rejected',
            affected.length > 0
              ? `Blocked and disconnected ${affected.join(', ')} from this VC.`
              : 'No valid members were selected to reject.',
            COLORS.ERROR
          ),
        ],
        components: [],
      });
    }

    if (interaction.customId === 'jtc_select_kick') {
      const kicked = [];
      for (const userId of selectedIds) {
        if (userId === tempRecord.ownerId || userId === botMember.id) continue;
        const targetMember = channel.members.get(userId);
        if (targetMember) {
          await targetMember.voice.disconnect('Disconnected by VC owner').catch(() => {});
          kicked.push(`<@${userId}>`);
        }
      }

      return interaction.update({
        content: '',
        embeds: [
          createInfoEmbed(
            '👢 Members Disconnected',
            kicked.length > 0
              ? `Disconnected ${kicked.join(', ')} from **${channel.name}**.`
              : 'None of the selected users were connected to this VC.',
            COLORS.PRIMARY
          ),
        ],
        components: [],
      });
    }

    if (interaction.customId === 'jtc_select_transfer') {
      const newOwnerId = selectedIds[0];
      const targetMember = await interaction.guild.members.fetch(newOwnerId).catch(() => null);
      if (!targetMember || targetMember.user.bot) {
        return interaction.update({
          content: '',
          embeds: [createErrorEmbed('Select a real server member (not a bot) to transfer ownership.')],
          components: [],
        });
      }

      const updated = updateTempChannel(channel.id, { ownerId: newOwnerId });
      if (channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ManageRoles)) {
        if (tempRecord.ownerId !== newOwnerId) {
          await channel.permissionOverwrites.delete(tempRecord.ownerId).catch(() => {});
        }
        const overwrite = buildManageableOwnerOverwrite(channel, botMember);
        if (Object.keys(overwrite).length > 0) {
          await channel.permissionOverwrites.edit(newOwnerId, overwrite).catch(() => {});
        }
      }

      await refreshJtcPanel(channel, updated);
      return interaction.update({
        content: '',
        embeds: [
          createInfoEmbed(
            '🤝 Ownership Transferred',
            `Transferred VC ownership to <@${newOwnerId}>!`,
            COLORS.ADDED
          ),
        ],
        components: [],
      });
    }
  }

  // MODALS
  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'jtc_modal_rename') {
      const newName = interaction.fields.getTextInputValue('jtc_input_name').trim();
      if (!newName) {
        return interaction.reply({
          embeds: [createErrorEmbed('Channel name cannot be empty.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      await channel.setName(newName.slice(0, 100));
      await refreshJtcPanel(channel, tempRecord);
      return interaction.reply({
        embeds: [
          createInfoEmbed('✏️ Renamed', `Voice channel renamed to **${channel.name}**.`, COLORS.ADDED),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (interaction.customId === 'jtc_modal_limit') {
      const raw = interaction.fields.getTextInputValue('jtc_input_limit').trim();
      const limit = Number.parseInt(raw, 10);
      if (Number.isNaN(limit) || limit < 0 || limit > 99) {
        return interaction.reply({
          embeds: [createErrorEmbed('Enter a valid number between `0` (unlimited) and `99`.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      await channel.setUserLimit(limit);
      await refreshJtcPanel(channel, tempRecord);
      return interaction.reply({
        embeds: [
          createInfoEmbed(
            '👥 User Limit Updated',
            limit === 0 ? 'User limit removed (**Unlimited**).' : `User limit set to **${limit} users**.`,
            COLORS.ADDED
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (interaction.customId === 'jtc_modal_bitrate') {
      const maxKbps = Math.floor((interaction.guild.maximumBitrate || 96_000) / 1000);
      const raw = interaction.fields.getTextInputValue('jtc_input_bitrate').trim();
      const kbps = Number.parseInt(raw, 10);
      if (Number.isNaN(kbps) || kbps < 8 || kbps > maxKbps) {
        return interaction.reply({
          embeds: [createErrorEmbed(`Enter a valid bitrate between \`8\` and \`${maxKbps}\` kbps.`)],
          flags: MessageFlags.Ephemeral,
        });
      }

      await channel.setBitrate(kbps * 1000);
      await refreshJtcPanel(channel, tempRecord);
      return interaction.reply({
        embeds: [
          createInfoEmbed('📶 Bitrate Updated', `Audio bitrate set to **${kbps} kbps**.`, COLORS.ADDED),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}

module.exports = {
  buildJtcControlEmbed,
  buildJtcControlRows,
  handleJtcInteraction,
};
