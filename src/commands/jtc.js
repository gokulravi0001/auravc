const {
  SlashCommandBuilder,
  ChannelType,
  PermissionFlagsBits,
  MessageFlags,
  EmbedBuilder,
} = require('discord.js');
const { getGuildJtc, setGuildJtc, removeGuildJtc } = require('../utils/jtcStore');
const { createInfoEmbed, createErrorEmbed, COLORS } = require('../utils/embeds');

const jtcCommand = {
  data: new SlashCommandBuilder()
    .setName('jtc')
    .setDescription('Configure Join-to-Create temporary voice channels')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Set up or create a Join-to-Create voice channel')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Existing voice channel to use (leave blank to create a new one)')
            .addChannelTypes(ChannelType.GuildVoice)
        )
        .addChannelOption((opt) =>
          opt
            .setName('category')
            .setDescription('Category where temporary VCs will be created')
            .addChannelTypes(ChannelType.GuildCategory)
        )
        .addStringOption((opt) =>
          opt
            .setName('name_template')
            .setDescription("Name for new VCs (use {user} for member name, default: {user}'s VC)")
            .setMaxLength(80)
        )
        .addIntegerOption((opt) =>
          opt
            .setName('user_limit')
            .setDescription('Default user limit for created VCs (0 = unlimited)')
            .setMinValue(0)
            .setMaxValue(99)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('View the current Join-to-Create configuration')
    )
    .addSubcommand((sub) =>
      sub
        .setName('disable')
        .setDescription('Disable Join-to-Create on this server')
    ),

  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand();
    const botMember = interaction.guild.members.me;

    if (subcommand === 'set') {
      if (
        !botMember.permissions.has(PermissionFlagsBits.ManageChannels) ||
        !botMember.permissions.has(PermissionFlagsBits.MoveMembers)
      ) {
        return interaction.reply({
          embeds: [
            createErrorEmbed(
              'I need **Manage Channels** and **Move Members** permissions to run Join-to-Create!'
            ),
          ],
          flags: MessageFlags.Ephemeral,
        });
      }

      let hubChannel = interaction.options.getChannel('channel');
      const category = interaction.options.getChannel('category');
      const nameTemplate = interaction.options.getString('name_template') || "{user}'s VC";
      const userLimit = interaction.options.getInteger('user_limit') ?? 0;

      await interaction.deferReply();

      let createdNew = false;
      if (!hubChannel) {
        hubChannel = await interaction.guild.channels.create({
          name: '➕ Join to Create',
          type: ChannelType.GuildVoice,
          parent: category?.id || interaction.channel?.parentId || null,
          reason: `Join-to-Create hub set up by ${interaction.user.tag}`,
        });
        createdNew = true;
      }

      const targetCategoryId = category?.id || hubChannel.parentId || null;

      setGuildJtc(interaction.guildId, {
        channelId: hubChannel.id,
        categoryId: targetCategoryId,
        nameTemplate,
        userLimit,
      });

      const warnManageRoles = !botMember.permissions.has(PermissionFlagsBits.ManageRoles);

      const embed = new EmbedBuilder()
        .setColor(COLORS.ADDED)
        .setTitle('✅ Join-to-Create Configured')
        .setDescription(
          createdNew
            ? `Created ${hubChannel} as your Join-to-Create hub! Anyone who joins it gets their own temporary VC with an interactive owner control panel.`
            : `Set ${hubChannel} as your Join-to-Create hub! Anyone who joins it gets their own temporary VC with an interactive owner control panel.`
        )
        .addFields(
          { name: '🎙️ Hub Channel', value: `${hubChannel}`, inline: true },
          {
            name: '📁 Category',
            value: targetCategoryId ? `<#${targetCategoryId}>` : 'None (Top-level)',
            inline: true,
          },
          { name: '🏷️ Name Template', value: `\`${nameTemplate}\``, inline: true },
          {
            name: '👥 User Limit',
            value: userLimit === 0 ? 'Unlimited' : `${userLimit} users`,
            inline: true,
          }
        )
        .setFooter({
          text: warnManageRoles
            ? 'Note: Grant Manage Roles to enable Lock, Hide, Permit & Reject controls.'
            : 'Temporary VCs include an interactive owner panel & auto-delete when empty.',
        })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    }

    if (subcommand === 'status') {
      const config = getGuildJtc(interaction.guildId);
      if (!config) {
        return interaction.reply({
          embeds: [
            createInfoEmbed(
              '🎙️ Join-to-Create Status',
              'Join-to-Create is currently **disabled**. Use `/jtc set` to enable it!',
              COLORS.INFO
            ),
          ],
          flags: MessageFlags.Ephemeral,
        });
      }

      const embed = new EmbedBuilder()
        .setColor(COLORS.PRIMARY)
        .setTitle('🎙️ Join-to-Create Status')
        .addFields(
          { name: '🎙️ Hub Channel', value: `<#${config.channelId}>`, inline: true },
          {
            name: '📁 Category',
            value: config.categoryId ? `<#${config.categoryId}>` : 'None (Top-level)',
            inline: true,
          },
          { name: '🏷️ Name Template', value: `\`${config.nameTemplate}\``, inline: true },
          {
            name: '👥 User Limit',
            value: config.userLimit === 0 ? 'Unlimited' : `${config.userLimit} users`,
            inline: true,
          }
        )
        .setTimestamp();

      return interaction.reply({ embeds: [embed] });
    }

    if (subcommand === 'disable') {
      const removed = removeGuildJtc(interaction.guildId);
      return interaction.reply({
        embeds: [
          createInfoEmbed(
            '🛑 Join-to-Create Disabled',
            removed
              ? 'Join-to-Create has been disabled for this server.'
              : 'Join-to-Create was not enabled on this server.',
            COLORS.PRIMARY
          ),
        ],
      });
    }
  },
};

module.exports = [jtcCommand];
