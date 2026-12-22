require('dotenv').config();

// Raise HTTP header size limit for undici fetch (needed by YouTube Innertube responses)
const undici = require('undici');
undici.setGlobalDispatcher(new undici.Agent({ maxHeaderSize: 131072 }));
globalThis.fetch = undici.fetch;
globalThis.Request = undici.Request;
globalThis.Response = undici.Response;
globalThis.Headers = undici.Headers;

const http = require('node:http');
const {
  Client,
  Collection,
  Events,
  GatewayIntentBits,
  MessageFlags,
} = require('discord.js');
const { allCommands, syncGuildCommands } = require('./src/commands');
const { initPlayer, getQueueNodeOptions } = require('./src/player/initPlayer');
const { handleMusicButton } = require('./src/player/handleButtons');
const { handleVcChatMessage } = require('./src/player/handleVcChatLinks');
const {
  handleVoiceStateUpdate,
  recoverGuildJtcConfig,
  cleanupOrphanTempChannels,
} = require('./src/jtc/handleJtc');
const { handleJtcInteraction } = require('./src/jtc/jtcControls');
const { removeTempChannel } = require('./src/utils/jtcStore');
const { createErrorEmbed } = require('./src/utils/embeds');
const { disableMessageButtons } = require('./src/utils/voiceChecks');
const {
  getActiveVc,
  getAllActiveVcs,
  setActiveVc,
  removeActiveVc,
} = require('./src/utils/vcStore');
const {
  isVcBanned,
  getVcStatus,
  removeVcStatus,
  restoreVcStatusIfSaved,
  restoreAllVcStatuses,
} = require('./src/utils/vcModStore');

const {
  DISCORD_TOKEN,
  CLIENT_ID,
  GUILD_ID,
  PORT,
  RENDER_EXTERNAL_URL,
  KEEP_ALIVE_URL,
} = process.env;

process.on('unhandledRejection', (reason) => {
  console.error('[UnhandledRejection]', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[UncaughtException]', err);
});

if (!DISCORD_TOKEN || !CLIENT_ID) {
  console.error(
    'Missing DISCORD_TOKEN or CLIENT_ID in .env file. Copy .env.example to .env and fill in your credentials.'
  );
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

if (PORT) {
  http
    .createServer((req, res) => {
      const payload = JSON.stringify({
        status: 'ok',
        ready: client.isReady(),
        uptimeSeconds: Math.floor(process.uptime()),
        guilds: client.guilds.cache.size,
        pingMs: client.ws.ping,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(payload);
    })
    .listen(Number(PORT), () => {
      console.log(`Health check server listening on port ${PORT}`);
    });
}

client.commands = new Collection();
for (const cmd of allCommands) {
  client.commands.set(cmd.data.name, cmd);
}

async function registerSlashCommands(readyClient) {
  await syncGuildCommands(readyClient, {
    token: DISCORD_TOKEN,
    clientId: CLIENT_ID,
    guildIdFilter: GUILD_ID,
  });
}

let activePlayer = null;
const reconnectingGuilds = new Set();
const statusRestoreTimers = new Map();

function scheduleVcStatusRestore(guildId, channelId, delayMs = 1500) {
  if (!guildId || !channelId || !getVcStatus(guildId, channelId)) return;

  const existing = statusRestoreTimers.get(channelId);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(() => {
    statusRestoreTimers.delete(channelId);
    restoreVcStatusIfSaved(client, guildId, channelId).catch(() => {});
  }, delayMs);
  timer.unref();
  statusRestoreTimers.set(channelId, timer);
}

async function rejoinSavedVc(guildId) {
  if (!activePlayer || reconnectingGuilds.has(guildId)) return;
  const saved = getActiveVc(guildId);
  if (!saved) return;

  reconnectingGuilds.add(guildId);
  try {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;

    const voiceChannel = guild.channels.cache.get(saved.voiceChannelId);
    if (!voiceChannel?.isVoiceBased()) {
      removeActiveVc(guildId);
      return;
    }

    const me = guild.members.me;
    if (me?.voice?.channelId === voiceChannel.id) return;

    const textChannel = guild.channels.cache.get(saved.textChannelId) || voiceChannel;
    const existing = activePlayer.queues.get(guildId);
    const queue =
      existing && !existing.deleted
        ? existing
        : activePlayer.queues.create(guild, getQueueNodeOptions(textChannel));

    await queue.connect(voiceChannel);
    console.log(`[24/7 VC] Connected to ${voiceChannel.name} in ${guild.name}`);
  } catch (err) {
    console.error(`[24/7 VC Rejoin Error] (${guildId}):`, err.message);
  } finally {
    reconnectingGuilds.delete(guildId);
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);

  try {
    activePlayer = await initPlayer(client);
    console.log('Music player & extractors initialized (YouTube, Spotify, SoundCloud, Apple Music, Direct Links).');
    await registerSlashCommands(readyClient);

    // Rejoin any saved 24/7 voice channels after restart
    for (const guildId of Object.keys(getAllActiveVcs())) {
      await rejoinSavedVc(guildId);
    }

    // Recover JTC hubs (survives ephemeral disk wipes) and clean up empty temp VCs
    for (const guild of readyClient.guilds.cache.values()) {
      recoverGuildJtcConfig(guild);
    }
    await cleanupOrphanTempChannels(readyClient);

    // Re-apply all permanent VC statuses on startup and periodically (Discord auto-clears them over time)
    await restoreAllVcStatuses(readyClient);
    setInterval(() => {
      restoreAllVcStatuses(readyClient).catch(() => {});
    }, 30 * 60_000).unref();
  } catch (err) {
    console.error('Initialization error:', err);
  }
});

client.on(Events.GuildCreate, async (guild) => {
  if (GUILD_ID) return;
  try {
    await syncGuildCommands(client, {
      token: DISCORD_TOKEN,
      clientId: CLIENT_ID,
      guildIdFilter: guild.id,
    });
  } catch (err) {
    console.error(`Failed to register commands on GuildCreate (${guild.id}):`, err.message);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      const command = client.commands.get(interaction.commandName);
      if (command?.autocomplete) {
        await command.autocomplete(interaction);
      }
      return;
    }

    if (interaction.isButton()) {
      if (interaction.customId?.startsWith('jtc_')) {
        await handleJtcInteraction(interaction);
      } else {
        await handleMusicButton(interaction);
      }
      return;
    }

    if (interaction.isUserSelectMenu() || interaction.isModalSubmit()) {
      if (interaction.customId?.startsWith('jtc_')) {
        await handleJtcInteraction(interaction);
      }
      return;
    }

    if (interaction.isChatInputCommand()) {
      const command = client.commands.get(interaction.commandName);
      if (!command) return;
      await command.execute(interaction);
    }
  } catch (err) {
    console.error('[Interaction Error]', err);
    const payload = {
      embeds: [createErrorEmbed('Something went wrong while running that action.')],
      flags: MessageFlags.Ephemeral,
    };

    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload).catch(() => {});
    } else if (interaction.isRepliable()) {
      await interaction.reply(payload).catch(() => {});
    }
  }
});

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  try {
    // Keep bot in VC 24/7 unless /disconnect explicitly removed it from vcStore
    if (oldState.member?.id === client.user?.id || newState.member?.id === client.user?.id) {
      const guildId = (newState.guild || oldState.guild)?.id;
      if (guildId) {
        if (newState.channelId && newState.channelId !== oldState.channelId) {
          const existing = getActiveVc(guildId);
          setActiveVc(guildId, newState.channelId, existing?.textChannelId || newState.channelId);
        } else if (oldState.channelId && !newState.channelId && getActiveVc(guildId)) {
          setTimeout(() => rejoinSavedVc(guildId), 2500).unref();
        }
      }
    }

    // Enforce VC bans immediately when a banned user joins or switches voice channels
    if (
      newState.channelId &&
      newState.channelId !== oldState.channelId &&
      newState.member &&
      !newState.member.user.bot &&
      isVcBanned(newState.guild.id, newState.id, newState.channelId)
    ) {
      await newState.disconnect('User is VC-banned').catch(() => {});
      return;
    }

    await handleVoiceStateUpdate(oldState, newState);

    // Keep permanent VC statuses intact (Discord clears VC statuses when a channel empties)
    if (oldState.channelId && oldState.channelId !== newState.channelId) {
      scheduleVcStatusRestore(oldState.guild.id, oldState.channelId);
    }
    if (newState.channelId && newState.channelId !== oldState.channelId) {
      scheduleVcStatusRestore(newState.guild.id, newState.channelId);
    }
  } catch (err) {
    console.error('[VoiceStateUpdate Error]', err);
  }
});

client.on(Events.ChannelDelete, (channel) => {
  if (channel?.guildId && channel?.id) {
    removeVcStatus(channel.guildId, channel.id);
    removeTempChannel(channel.id);
  }
});

client.on(Events.MessageCreate, async (message) => {
  try {
    await handleVcChatMessage(message);
  } catch (err) {
    console.error('[MessageCreate Error]', err);
  }
});

client.on(Events.Error, (err) => {
  console.error('[Discord Client Error]', err);
});

client.on(Events.ShardError, (err) => {
  console.error('[Discord Shard Error]', err);
});

client.on(Events.ShardReconnecting, (id) => {
  console.warn(`[Shard ${id}] Reconnecting to Discord...`);
});

client.on(Events.ShardResume, (id) => {
  console.log(`[Shard ${id}] Connection resumed.`);
});

const pingTarget = KEEP_ALIVE_URL || RENDER_EXTERNAL_URL;
if (pingTarget) {
  const pingUrl = `${pingTarget.replace(/\/$/, '')}/health`;
  setInterval(() => {
    fetch(pingUrl).catch(() => {});
  }, 10 * 60 * 1000).unref();
}

async function handleShutdown(signal) {
  console.log(`[Shutdown] Received ${signal}, disabling active player cards...`);
  try {
    if (activePlayer?.queues?.cache) {
      await Promise.allSettled(
        Array.from(activePlayer.queues.cache.values()).map((q) =>
          disableMessageButtons(q.metadata?.nowPlayingMessage)
        )
      );
    }
  } catch {
    // Ignore shutdown cleanup errors
  }
  process.exit(0);
}

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));

client.login(DISCORD_TOKEN);
