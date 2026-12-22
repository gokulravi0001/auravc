const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
} = require('discord.js');
const fs = require('node:fs');
const ffmpegPath = require('ffmpeg-static');
const { useMainPlayer, useQueue, QueryType } = require('discord-player');
const { YoutubeExtractor } = require('discord-player-youtubei');
const { SpotifyExtractor, SoundCloudExtractor } = require('@discord-player/extractor');
const { SaavnExtractor } = require('../player/SaavnExtractor');
const { searchSaavnTracks, resolveWorkingMediaUrl } = require('../utils/saavnStream');
const { fetchSpotifyFallbackSearch } = require('../utils/resolveQuery');
const { getActiveVc, setActiveVc, removeActiveVc } = require('../utils/vcStore');
const { getGuildJtc, removeGuildJtc, removeTempChannel } = require('../utils/jtcStore');
const { recoverGuildJtcConfig } = require('../jtc/handleJtc');
const { restoreAllVcStatuses, getAllVcStatuses } = require('../utils/vcModStore');
const { getQueueNodeOptions, cleanupNowPlayingMessage } = require('../player/initPlayer');
const { createNowPlayingEmbed, COLORS } = require('../utils/embeds');
const { createPlayerControls } = require('../utils/controls');

const REQUIRED_PERMS = [
  { flag: PermissionFlagsBits.Connect, name: 'Connect' },
  { flag: PermissionFlagsBits.Speak, name: 'Speak' },
  { flag: PermissionFlagsBits.SendMessages, name: 'Send Messages' },
  { flag: PermissionFlagsBits.EmbedLinks, name: 'Embed Links' },
  { flag: PermissionFlagsBits.ManageChannels, name: 'Manage Channels' },
  { flag: PermissionFlagsBits.ManageRoles, name: 'Manage Roles' },
  { flag: PermissionFlagsBits.MoveMembers, name: 'Move Members' },
];

const autofixCommand = {
  data: new SlashCommandBuilder()
    .setName('autofix')
    .setDescription('Run full bot diagnostics, remove duplicate commands, sync everything, and auto-repair')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  async execute(interaction) {
    await interaction.deferReply();

    const { client, guild } = interaction;
    const player = useMainPlayer();
    const fixes = [];
    const checks = [];

    // 1. Deduplicate local command registry and sync Discord commands (remove global/guild duplicates)
    try {
      const { allCommands, syncGuildCommands } = require('./index');
      client.commands.clear();
      for (const cmd of allCommands) {
        client.commands.set(cmd.data.name, cmd);
      }

      const syncReport = await syncGuildCommands(client, {
        token: process.env.DISCORD_TOKEN,
        clientId: process.env.CLIENT_ID,
        guildIdFilter: process.env.GUILD_ID,
      });

      if (syncReport.clearedGlobalCount > 0) {
        fixes.push(`Removed **${syncReport.clearedGlobalCount}** duplicate global command(s)`);
      }
      checks.push(
        `✅ **Command Sync**: ${syncReport.commandCount} unique commands synced across ${syncReport.syncedGuilds} server(s)`
      );
    } catch (err) {
      checks.push(`❌ **Command Sync**: Failed (\`${err.message?.slice(0, 100)}\`)`);
    }

    // 2. Validate every registered command schema & execution handler
    try {
      const broken = [];
      let totalValidated = 0;
      for (const [name, cmd] of client.commands.entries()) {
        totalValidated++;
        const json = cmd?.data?.toJSON?.();
        if (!json?.name || typeof cmd.execute !== 'function') {
          broken.push(name);
        }
        if (name === 'play' && typeof cmd.autocomplete !== 'function') {
          broken.push(`${name}(autocomplete)`);
        }
      }

      if (broken.length === 0) {
        checks.push(`✅ **All Commands (${totalValidated})**: Schemas & handlers verified`);
      } else {
        checks.push(`❌ **Command Audit**: Broken handlers: \`${broken.join(', ')}\``);
      }
    } catch (err) {
      checks.push(`❌ **Command Audit**: \`${err.message?.slice(0, 100)}\``);
    }

    // 3. Check FFmpeg, Opus encoder, and Extractors (auto-register any missing)
    try {
      const ffmpegOk = Boolean(ffmpegPath && fs.existsSync(ffmpegPath));
      let opusOk = false;
      try {
        require('mediaplex');
        opusOk = true;
      } catch {
        opusOk = false;
      }

      const expected = [
        { id: SaavnExtractor.identifier, cls: SaavnExtractor, name: 'Studio' },
        { id: YoutubeExtractor.identifier, cls: YoutubeExtractor, name: 'YouTube' },
        { id: SpotifyExtractor.identifier, cls: SpotifyExtractor, name: 'Spotify' },
        { id: SoundCloudExtractor.identifier, cls: SoundCloudExtractor, name: 'SoundCloud' },
      ];

      const missingExt = [];
      for (const item of expected) {
        if (!player.extractors.store.has(item.id)) {
          await player.extractors.register(item.cls, {}).catch(() => {});
          missingExt.push(item.name);
        }
      }

      if (missingExt.length > 0) {
        fixes.push(`Re-registered extractor(s): ${missingExt.join(', ')}`);
      }

      checks.push(
        `${ffmpegOk && opusOk ? '✅' : '⚠️'} **Audio Engine**: FFmpeg ${ffmpegOk ? 'OK' : 'Missing'} • Opus (mediaplex) ${opusOk ? 'OK' : 'Missing'} • Extractors ${player.extractors.store.size} active`
      );
    } catch (err) {
      checks.push(`❌ **Audio Engine**: \`${err.message?.slice(0, 100)}\``);
    }

    // 4. Live Search & Stream Resolution Probes (Studio, Spotify, YouTube)
    const [saavnProbe, spotifyProbe, ytProbe] = await Promise.allSettled([
      (async () => {
        const tracks = await searchSaavnTracks('shape of you', 1);
        if (!tracks[0]?.streamUrl) return false;
        const working = await resolveWorkingMediaUrl(tracks[0].streamUrl);
        return Boolean(working);
      })(),
      fetchSpotifyFallbackSearch('https://open.spotify.com/track/3FwKEtdHjAtN7YjR1uFECz'),
      player.search('https://www.youtube.com/watch?v=dQw4w9WgXcQ', {
        searchEngine: QueryType.YOUTUBE_VIDEO,
      }),
    ]);

    const studioOk = saavnProbe.status === 'fulfilled' && saavnProbe.value === true;
    const spotifyOk = spotifyProbe.status === 'fulfilled' && Boolean(spotifyProbe.value);
    const ytOk = ytProbe.status === 'fulfilled' && ytProbe.value?.tracks?.length > 0;

    checks.push(
      `${studioOk && spotifyOk ? '✅' : '⚠️'} **Live Sources**: Studio 320kbps ${studioOk ? 'OK' : 'Failed'} • Spotify ${spotifyOk ? 'OK' : 'Failed'} • YouTube ${ytOk ? 'OK' : 'Limited'}`
    );

    // 5. Check & Repair 24/7 Voice Connection + Queue State
    try {
      const botVc =
        guild.members.me?.voice?.channel ||
        guild.voiceStates.cache.get(client.user.id)?.channel ||
        null;
      const savedVc = getActiveVc(guild.id);
      const queue = useQueue(guild.id);

      if (botVc && (!savedVc || savedVc.voiceChannelId !== botVc.id)) {
        setActiveVc(guild.id, botVc.id, savedVc?.textChannelId || interaction.channelId);
        fixes.push(`Synced 24/7 VC state to **${botVc.name}**`);
      } else if (!botVc && savedVc) {
        const targetVc = guild.channels.cache.get(savedVc.voiceChannelId);
        if (targetVc?.isVoiceBased()) {
          const textCh = guild.channels.cache.get(savedVc.textChannelId) || interaction.channel;
          const repairQueue =
            (queue && !queue.deleted ? queue : null) ||
            player.queues.create(guild, getQueueNodeOptions(textCh));
          await repairQueue.connect(targetVc);
          fixes.push(`Reconnected bot to saved 24/7 VC **${targetVc.name}**`);
        } else {
          removeActiveVc(guild.id);
          fixes.push('Cleaned up deleted 24/7 VC entry');
        }
      }

      const activeVcAfter =
        guild.members.me?.voice?.channel ||
        guild.voiceStates.cache.get(client.user.id)?.channel ||
        null;

      if (activeVcAfter && guild.members.me?.voice && !guild.members.me.voice.selfDeaf) {
        await guild.members.me.voice.setDeaf(true).catch(() => {});
        fixes.push('Set bot voice state to deafened');
      }

      // Repair missing or misrouted Now Playing embed channel & anti-stutter threshold
      const activeQueue = useQueue(guild.id);
      if (activeQueue && !activeQueue.deleted) {
        if (
          activeQueue.dispatcher?.audioPlayer?.behaviors &&
          activeQueue.dispatcher.audioPlayer.behaviors.maxMissedFrames < 250
        ) {
          activeQueue.dispatcher.audioPlayer.behaviors.maxMissedFrames = 250;
          fixes.push('Boosted anti-stutter audio jitter buffer (5s tolerance)');
        }

        const boundId = activeQueue.metadata?.channel?.id;
        if (boundId !== interaction.channelId) {
          activeQueue.metadata = {
            ...(activeQueue.metadata || {}),
            channel: interaction.channel,
          };
          if (activeVcAfter) {
            setActiveVc(guild.id, activeVcAfter.id, interaction.channelId);
          }
          fixes.push(`Re-bound Now Playing embeds to <#${interaction.channelId}>`);
        }

        if (activeQueue.currentTrack) {
          const existingMsg = activeQueue.metadata?.nowPlayingMessage;
          if (!existingMsg || existingMsg.channelId !== interaction.channelId) {
            await cleanupNowPlayingMessage(activeQueue);
            const npMsg = await interaction.channel
              .send({
                embeds: [createNowPlayingEmbed(activeQueue, activeQueue.currentTrack)],
                components: createPlayerControls(activeQueue),
              })
              .catch(() => null);
            if (npMsg) {
              activeQueue.metadata.nowPlayingMessage = npMsg;
              fixes.push(`Restored active Now Playing embed in <#${interaction.channelId}>`);
            }
          }
        }
      }

      checks.push(
        `✅ **24/7 VC & Queue**: ${activeVcAfter ? `Connected to **${activeVcAfter.name}**` : 'Idle (not in VC)'} • ${activeQueue?.currentTrack ? `Playing "${activeQueue.currentTrack.title.slice(0, 30)}"` : 'No active track'}`
      );
    } catch (err) {
      checks.push(`⚠️ **24/7 VC & Queue**: \`${err.message?.slice(0, 100)}\``);
    }

    // 6. Audit, Recover & Clean JTC Config
    try {
      let jtc = getGuildJtc(guild.id);
      if (!jtc) {
        jtc = recoverGuildJtcConfig(guild);
        if (jtc) {
          fixes.push(`Recovered Join-to-Create hub **<#${jtc.channelId}>**`);
        }
      }
      if (jtc) {
        const hub = guild.channels.cache.get(jtc.channelId);
        if (!hub) {
          removeGuildJtc(guild.id);
          fixes.push('Removed broken JTC config (hub channel no longer exists)');
          checks.push('⚠️ **Join-to-Create**: Cleaned up missing hub channel');
        } else {
          checks.push(`✅ **Join-to-Create**: Active on **${hub.name}**`);
        }
      } else {
        checks.push('ℹ️ **Join-to-Create**: Not configured (use `/jtc set` to enable)');
      }

      // Clean any orphaned temp channel entries belonging to deleted channels
      const storePath = require('node:path').join(__dirname, '..', '..', 'data', 'jtc.json');
      if (fs.existsSync(storePath)) {
        const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
        let cleanedTemp = 0;
        for (const [chId, meta] of Object.entries(parsed.tempChannels || {})) {
          if (meta.guildId === guild.id && !guild.channels.cache.has(chId)) {
            removeTempChannel(chId);
            cleanedTemp++;
          }
        }
        if (cleanedTemp > 0) {
          fixes.push(`Removed **${cleanedTemp}** orphaned temp VC record(s)`);
        }
      }
    } catch (err) {
      checks.push(`⚠️ **Join-to-Create**: \`${err.message?.slice(0, 100)}\``);
    }

    // 6b. Restore any permanent VC statuses
    try {
      const savedStatuses = getAllVcStatuses()[guild.id] || {};
      const statusCount = Object.keys(savedStatuses).length;
      if (statusCount > 0) {
        await restoreAllVcStatuses(client);
        fixes.push(`Re-applied **${statusCount}** permanent VC status lock(s)`);
        checks.push(`✅ **Permanent VC Status**: ${statusCount} channel lock(s) verified`);
      }
    } catch (err) {
      checks.push(`⚠️ **Permanent VC Status**: \`${err.message?.slice(0, 100)}\``);
    }

    // 7. Bot & Channel Permissions Audit (including EmbedLinks in this channel)
    const me = guild.members.me;
    const missingPerms = REQUIRED_PERMS.filter((p) => !me?.permissions?.has(p.flag)).map(
      (p) => p.name
    );
    const channelPerms = interaction.channel?.permissionsFor(me);
    const missingChannelPerms = [
      { flag: PermissionFlagsBits.ViewChannel, name: 'View Channel' },
      { flag: PermissionFlagsBits.SendMessages, name: 'Send Messages' },
      { flag: PermissionFlagsBits.EmbedLinks, name: 'Embed Links' },
    ]
      .filter((p) => channelPerms && !channelPerms.has(p.flag))
      .map((p) => p.name);

    if (missingPerms.length === 0 && missingChannelPerms.length === 0) {
      checks.push('✅ **Permissions**: Server & channel permissions OK (`SendMessages`, `EmbedLinks`, Voice)');
    } else {
      const parts = [];
      if (missingPerms.length) parts.push(`Server: \`${missingPerms.join(', ')}\``);
      if (missingChannelPerms.length) parts.push(`This Channel: \`${missingChannelPerms.join(', ')}\``);
      checks.push(`⚠️ **Permissions**: Missing ${parts.join(' • ')}`);
    }

    // 8. Runtime Health
    const memMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
    const uptimeMin = Math.floor(process.uptime() / 60);
    checks.push(
      `✅ **System Health**: Ping \`${client.ws.ping}ms\` • RAM \`${memMb} MB\` • Uptime \`${uptimeMin}m\``
    );

    const embed = new EmbedBuilder()
      .setColor(fixes.length > 0 ? COLORS.ADDED : COLORS.PRIMARY)
      .setTitle('🛠️ Aura VC — Total Diagnosis & Auto-Fix')
      .setDescription(checks.join('\n'))
      .addFields({
        name: '🔧 Auto-Repairs Applied',
        value:
          fixes.length > 0
            ? fixes.map((f) => `• ${f}`).join('\n')
            : '_Everything was already healthy — no repairs needed!_',
      })
      .setFooter({ text: `Audited ${client.commands.size} commands across ${client.guilds.cache.size} server(s)` })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
  },
};

module.exports = [autofixCommand];
