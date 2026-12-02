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
  REST,
  Routes,
} = require('discord.js');
const { allCommands } = require('./src/commands');
const { initPlayer } = require('./src/player/initPlayer');
const { handleMusicButton } = require('./src/player/handleButtons');
const { handleVcChatMessage } = require('./src/player/handleVcChatLinks');
const { handleVoiceStateUpdate } = require('./src/jtc/handleJtc');
const { createErrorEmbed } = require('./src/utils/embeds');
const { disableMessageButtons } = require('./src/utils/voiceChecks');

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
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  const body = allCommands.map((c) => c.data.toJSON());

  if (GUILD_ID) {
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body });
    console.log(`Registered ${body.length} guild slash commands for ${GUILD_ID}.`);
    return;
  }

  // Clear global commands to avoid duplicates, then register per-guild for instant visibility
  await rest.put(Routes.applicationCommands(CLIENT_ID), { body: [] });

  for (const guild of readyClient.guilds.cache.values()) {
    try {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, guild.id), { body });
      console.log(`Registered ${body.length} instant slash commands in guild ${guild.name} (${guild.id}).`);
    } catch (err) {
      console.error(`Failed to register commands in guild ${guild.id}:`, err.message);
    }
  }
}

let activePlayer = null;

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);

  try {
    activePlayer = await initPlayer(client);
    console.log('Music player & extractors initialized (YouTube, Spotify, SoundCloud, Apple Music, Direct Links).');
    await registerSlashCommands(readyClient);
  } catch (err) {
    console.error('Initialization error:', err);
  }
});

client.on(Events.GuildCreate, async (guild) => {
  if (GUILD_ID) return;
  try {
    const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
    const body = allCommands.map((c) => c.data.toJSON());
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, guild.id), { body });
    console.log(`Registered ${body.length} instant slash commands for new guild ${guild.name} (${guild.id}).`);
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
      await handleMusicButton(interaction);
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
    await handleVoiceStateUpdate(oldState, newState);
  } catch (err) {
    console.error('[VoiceStateUpdate Error]', err);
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
