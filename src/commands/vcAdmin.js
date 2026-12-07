const {
  SlashCommandBuilder,
  ChannelType,
  PermissionFlagsBits,
  MessageFlags,
} = require('discord.js');
const { createInfoEmbed, createErrorEmbed, COLORS } = require('../utils/embeds');
const { addVcBan, removeVcBan } = require('../utils/vcModStore');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getJoinableVoiceChannels(guild, botMember) {
  return guild.channels.cache
    .filter(
      (ch) =>
        ch.type === ChannelType.GuildVoice &&
        ch.id !== guild.afkChannelId &&
        ch.permissionsFor(botMember)?.has(PermissionFlagsBits.Connect) &&
        ch.permissionsFor(botMember)?.has(PermissionFlagsBits.MoveMembers)
    )
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((ch) => ch);
}

async function ensureBotPerms(interaction, perms) {
  const me = interaction.guild.members.me;
  const missing = perms.filter((p) => !me?.permissions?.has(p.flag)).map((p) => p.name);
  if (missing.length > 0) {
    await interaction.reply({
      embeds: [createErrorEmbed(`I am missing required permission(s): **${missing.join(', ')}**.`)],
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }
  return true;
}

const vcCommand = {
  data: new SlashCommandBuilder()
    .setName('vc')
    .setDescription('Voice channel moderation and mass-control commands')
    .setDefaultMemberPermissions(PermissionFlagsBits.MoveMembers)
    .addSubcommand((sub) =>
      sub
        .setName('move')
        .setDescription('Move everyone from one voice channel to another')
        .addChannelOption((opt) =>
          opt
            .setName('to')
            .setDescription('Destination voice channel')
            .addChannelTypes(ChannelType.GuildVoice)
            .setRequired(true)
        )
        .addChannelOption((opt) =>
          opt
            .setName('from')
            .setDescription('Source voice channel (defaults to your current VC)')
            .addChannelTypes(ChannelType.GuildVoice)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('disconnect')
        .setDescription('Mass kick/disconnect everyone in a voice channel')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Voice channel to clear (defaults to your current VC)')
            .addChannelTypes(ChannelType.GuildVoice)
        )
        .addBooleanOption((opt) =>
          opt
            .setName('include_bots')
            .setDescription('Also disconnect bots in that VC (default: False)')
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('flight')
        .setDescription('Mass flight: move everyone in a VC through every voice channel in the server')
        .addIntegerOption((opt) =>
          opt
            .setName('rounds')
            .setDescription('How many full server VC loops to run (1-5, default: 1)')
            .setMinValue(1)
            .setMaxValue(5)
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Voice channel to take on a flight (defaults to your current VC)')
            .addChannelTypes(ChannelType.GuildVoice)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('ban')
        .setDescription('Ban a member from joining voice channels')
        .addUserOption((opt) =>
          opt.setName('user').setDescription('Member to VC-ban').setRequired(true)
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Specific VC to ban from (leave blank for all VCs)')
            .addChannelTypes(ChannelType.GuildVoice)
        )
        .addStringOption((opt) =>
          opt.setName('reason').setDescription('Reason for VC ban').setMaxLength(200)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('unban')
        .setDescription('Remove a VC ban from a member')
        .addUserOption((opt) =>
          opt.setName('user').setDescription('Member to VC-unban').setRequired(true)
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Specific VC to unban from (leave blank to lift all VC bans)')
            .addChannelTypes(ChannelType.GuildVoice)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('timeout')
        .setDescription('Timeout a member and remove them from voice chat')
        .addUserOption((opt) =>
          opt.setName('user').setDescription('Member to timeout').setRequired(true)
        )
        .addIntegerOption((opt) =>
          opt
            .setName('minutes')
            .setDescription('Timeout duration in minutes (1 to 40320)')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(40320)
        )
        .addStringOption((opt) =>
          opt.setName('reason').setDescription('Reason for timeout').setMaxLength(200)
        )
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const { guild, member } = interaction;
    const botMember = guild.members.me;

    if (sub === 'move') {
      const ok = await ensureBotPerms(interaction, [
        { flag: PermissionFlagsBits.MoveMembers, name: 'Move Members' },
      ]);
      if (!ok) return;

      const dest = interaction.options.getChannel('to', true);
      const source = interaction.options.getChannel('from') || member?.voice?.channel;
      if (!source) {
        return interaction.reply({
          embeds: [createErrorEmbed('Join a voice channel or choose a **`from`** voice channel.')],
          flags: MessageFlags.Ephemeral,
        });
      }
      if (source.id === dest.id) {
        return interaction.reply({
          embeds: [createErrorEmbed('Source and destination voice channels cannot be the same.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      const members = Array.from(source.members.values());
      if (members.length === 0) {
        return interaction.reply({
          embeds: [createErrorEmbed(`No members are currently in **${source.name}**.`)],
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply();
      let moved = 0;
      for (const m of members) {
        try {
          await m.voice.setChannel(dest, `Mass VC move by ${interaction.user.tag}`);
          moved++;
        } catch {
          // Skip individual move failures
        }
      }

      return interaction.editReply({
        embeds: [
          createInfoEmbed(
            '🔀 Mass VC Move Complete',
            `Moved **${moved}/${members.length}** member(s) from **${source.name}** to **${dest.name}**.`,
            COLORS.ADDED
          ),
        ],
      });
    }

    if (sub === 'disconnect') {
      const ok = await ensureBotPerms(interaction, [
        { flag: PermissionFlagsBits.MoveMembers, name: 'Move Members' },
      ]);
      if (!ok) return;

      const targetVc = interaction.options.getChannel('channel') || member?.voice?.channel;
      const includeBots = interaction.options.getBoolean('include_bots') ?? false;
      if (!targetVc) {
        return interaction.reply({
          embeds: [createErrorEmbed('Join a voice channel or choose a **`channel`** to clear.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      const targets = Array.from(targetVc.members.values()).filter(
        (m) => includeBots || !m.user.bot
      );
      if (targets.length === 0) {
        return interaction.reply({
          embeds: [createErrorEmbed(`No members to disconnect in **${targetVc.name}**.`)],
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply();
      let kicked = 0;
      for (const m of targets) {
        try {
          await m.voice.disconnect(`Mass VC disconnect by ${interaction.user.tag}`);
          kicked++;
        } catch {
          // Skip individual disconnect failures
        }
      }

      return interaction.editReply({
        embeds: [
          createInfoEmbed(
            '👢 Mass VC Disconnect',
            `Disconnected **${kicked}/${targets.length}** member(s) from **${targetVc.name}**.`,
            COLORS.PRIMARY
          ),
        ],
      });
    }

    if (sub === 'flight') {
      const ok = await ensureBotPerms(interaction, [
        { flag: PermissionFlagsBits.MoveMembers, name: 'Move Members' },
      ]);
      if (!ok) return;

      const startVc = interaction.options.getChannel('channel') || member?.voice?.channel;
      const rounds = interaction.options.getInteger('rounds') || 1;
      if (!startVc) {
        return interaction.reply({
          embeds: [createErrorEmbed('Join a voice channel or choose a **`channel`** first.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      const passengers = Array.from(startVc.members.values()).filter((m) => !m.user.bot);
      if (passengers.length === 0) {
        return interaction.reply({
          embeds: [createErrorEmbed(`No members in **${startVc.name}** to take on a flight.`)],
          flags: MessageFlags.Ephemeral,
        });
      }

      const route = getJoinableVoiceChannels(guild, botMember);
      if (route.length < 2) {
        return interaction.reply({
          embeds: [createErrorEmbed('Need at least **2 accessible voice channels** in the server for a flight.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply();
      await interaction.editReply({
        embeds: [
          createInfoEmbed(
            '✈️ Mass VC Flight Departing',
            `Moving **${passengers.length}** member(s) from **${startVc.name}** across **${route.length}** voice channels for **${rounds}** round(s)...`,
            COLORS.INFO
          ),
        ],
      });

      let hops = 0;
      for (let r = 0; r < rounds; r++) {
        for (const vc of route) {
          await Promise.allSettled(
            passengers.map(async (p) => {
              if (p.voice?.channelId) {
                await p.voice.setChannel(vc, `Mass VC flight by ${interaction.user.tag}`);
              }
            })
          );
          hops++;
          await sleep(750);
        }
      }

      await Promise.allSettled(
        passengers.map(async (p) => {
          if (p.voice?.channelId && p.voice.channelId !== startVc.id) {
            await p.voice.setChannel(startVc, 'Mass VC flight landed').catch(() => {});
          }
        })
      );

      return interaction.editReply({
        embeds: [
          createInfoEmbed(
            '🛬 Mass VC Flight Landed',
            `Completed **${rounds}** round(s) (**${hops}** stops) with **${passengers.length}** passenger(s) and returned to **${startVc.name}**.`,
            COLORS.ADDED
          ),
        ],
      });
    }

    if (sub === 'ban') {
      if (
        !interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers) &&
        !interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) &&
        !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
      ) {
        return interaction.reply({
          embeds: [createErrorEmbed('You need **Moderate Members** or **Manage Channels** to VC-ban.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      const ok = await ensureBotPerms(interaction, [
        { flag: PermissionFlagsBits.MoveMembers, name: 'Move Members' },
      ]);
      if (!ok) return;

      const targetUser = interaction.options.getUser('user', true);
      const targetVc = interaction.options.getChannel('channel');
      const reason = interaction.options.getString('reason') || 'VC banned by moderator';

      if (targetUser.id === guild.ownerId || targetUser.id === interaction.client.user.id) {
        return interaction.reply({
          embeds: [createErrorEmbed('Cannot VC-ban the server owner or the bot itself.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
      if (
        targetMember &&
        interaction.user.id !== guild.ownerId &&
        member.roles.highest.comparePositionTo(targetMember.roles.highest) <= 0
      ) {
        return interaction.reply({
          embeds: [createErrorEmbed('You cannot VC-ban a member with an equal or higher role.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply();
      addVcBan(guild.id, targetUser.id, targetVc?.id || '*', {
        reason,
        moderatorId: interaction.user.id,
      });

      if (targetVc && botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
        await targetVc.permissionOverwrites
          .edit(targetUser.id, { Connect: false }, { reason: `VC ban by ${interaction.user.tag}` })
          .catch(() => {});
      }

      if (
        targetMember?.voice?.channelId &&
        (!targetVc || targetMember.voice.channelId === targetVc.id)
      ) {
        await targetMember.voice.disconnect(`VC banned: ${reason}`).catch(() => {});
      }

      return interaction.editReply({
        embeds: [
          createInfoEmbed(
            '🚫 VC Ban Applied',
            `Banned ${targetUser} from ${targetVc ? `**${targetVc.name}**` : '**all voice channels**'}.\n**Reason:** ${reason}`,
            COLORS.ERROR
          ),
        ],
      });
    }

    if (sub === 'unban') {
      if (
        !interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers) &&
        !interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) &&
        !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
      ) {
        return interaction.reply({
          embeds: [createErrorEmbed('You need **Moderate Members** or **Manage Channels** to VC-unban.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      const targetUser = interaction.options.getUser('user', true);
      const targetVc = interaction.options.getChannel('channel');
      const removed = removeVcBan(guild.id, targetUser.id, targetVc?.id || null);

      if (targetVc && botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
        await targetVc.permissionOverwrites.delete(targetUser.id).catch(() => {});
      }

      return interaction.reply({
        embeds: [
          createInfoEmbed(
            '✅ VC Unban',
            removed
              ? `Lifted VC ban for ${targetUser}${targetVc ? ` in **${targetVc.name}**` : ''}.`
              : `${targetUser} had no active VC ban${targetVc ? ` in **${targetVc.name}**` : ''}.`,
            COLORS.ADDED
          ),
        ],
      });
    }

    if (sub === 'timeout') {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) {
        return interaction.reply({
          embeds: [createErrorEmbed('You need the **Moderate Members** permission to timeout users.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      const ok = await ensureBotPerms(interaction, [
        { flag: PermissionFlagsBits.ModerateMembers, name: 'Moderate Members' },
      ]);
      if (!ok) return;

      const targetUser = interaction.options.getUser('user', true);
      const minutes = interaction.options.getInteger('minutes', true);
      const reason = interaction.options.getString('reason') || `Timed out by ${interaction.user.tag}`;

      const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
      if (!targetMember) {
        return interaction.reply({
          embeds: [createErrorEmbed('Could not find that member in this server.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      if (!targetMember.moderatable) {
        return interaction.reply({
          embeds: [createErrorEmbed('I cannot timeout this member (check role hierarchy).')],
          flags: MessageFlags.Ephemeral,
        });
      }

      if (
        interaction.user.id !== guild.ownerId &&
        member.roles.highest.comparePositionTo(targetMember.roles.highest) <= 0
      ) {
        return interaction.reply({
          embeds: [createErrorEmbed('You cannot timeout a member with an equal or higher role.')],
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply();
      await targetMember.timeout(minutes * 60_000, reason);
      if (targetMember.voice?.channelId) {
        await targetMember.voice.disconnect(`VC timeout: ${reason}`).catch(() => {});
      }

      return interaction.editReply({
        embeds: [
          createInfoEmbed(
            '⏳ VC Timeout Applied',
            `Timed out ${targetUser} for **${minutes} minute(s)** and removed them from voice.\n**Reason:** ${reason}`,
            COLORS.PAUSED
          ),
        ],
      });
    }
  },
};

const flightCommand = {
  data: new SlashCommandBuilder()
    .setName('flight')
    .setDescription('Move a VC member across all voice channels in the server')
    .setDefaultMemberPermissions(PermissionFlagsBits.MoveMembers)
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Member currently in a VC').setRequired(true)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('rounds')
        .setDescription('Number of times to cycle through all VCs (1-5, default: 1)')
        .setMinValue(1)
        .setMaxValue(5)
    ),

  async execute(interaction) {
    const ok = await ensureBotPerms(interaction, [
      { flag: PermissionFlagsBits.MoveMembers, name: 'Move Members' },
    ]);
    if (!ok) return;

    const targetUser = interaction.options.getUser('user', true);
    const rounds = interaction.options.getInteger('rounds') || 1;
    const targetMember = await interaction.guild.members.fetch(targetUser.id).catch(() => null);

    if (!targetMember?.voice?.channel) {
      return interaction.reply({
        embeds: [createErrorEmbed(`${targetUser} is not in a voice channel right now.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    const startVc = targetMember.voice.channel;
    const route = getJoinableVoiceChannels(interaction.guild, interaction.guild.members.me);
    if (route.length < 2) {
      return interaction.reply({
        embeds: [createErrorEmbed('Need at least **2 accessible voice channels** in the server for a flight.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply();
    await interaction.editReply({
      embeds: [
        createInfoEmbed(
          '✈️ Flight Departing',
          `Flying ${targetUser} across **${route.length}** voice channels for **${rounds}** round(s)...`,
          COLORS.INFO
        ),
      ],
    });

    let hops = 0;
    for (let r = 0; r < rounds; r++) {
      for (const vc of route) {
        if (!targetMember.voice?.channelId) break;
        await targetMember.voice
          .setChannel(vc, `Flight by ${interaction.user.tag}`)
          .catch(() => {});
        hops++;
        await sleep(700);
      }
      if (!targetMember.voice?.channelId) break;
    }

    if (targetMember.voice?.channelId && targetMember.voice.channelId !== startVc.id) {
      await targetMember.voice.setChannel(startVc, 'Flight landed').catch(() => {});
    }

    return interaction.editReply({
      embeds: [
        createInfoEmbed(
          '🛬 Flight Landed',
          `${targetUser} completed **${hops}** stop(s) across **${rounds}** round(s)${targetMember.voice?.channelId ? ` and returned to **${startVc.name}**` : ' (disconnected mid-flight)'}.`,
          COLORS.ADDED
        ),
      ],
    });
  },
};

module.exports = [vcCommand, flightCommand];
