require('dotenv').config();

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
const { handleVoiceStateUpdate } = require('./src/jtc/handleJtc');
const { createErrorEmbed } = require('./src/utils/embeds');

const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID, PORT } = process.env;

if (PORT) {
  http
    .createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('Aura VC bot is running');
    })
    .listen(Number(PORT), () => {
      console.log(`Health check server listening on port ${PORT}`);
    });
}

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
  ],
});

client.commands = new Collection();
for (const cmd of allCommands) {
  client.commands.set(cmd.data.name, cmd);
}

async function registerSlashCommands() {
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  const body = allCommands.map((c) => c.data.toJSON());

  if (GUILD_ID) {
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body });
    console.log(`Registered ${body.length} guild slash commands for ${GUILD_ID}.`);
  } else {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body });
    console.log(`Registered ${body.length} global slash commands.`);
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);

  try {
    await initPlayer(client);
    console.log('Music player & extractors initialized (YouTube, Spotify, SoundCloud, Apple Music, Direct Links).');
    await registerSlashCommands();
  } catch (err) {
    console.error('Initialization error:', err);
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

client.login(DISCORD_TOKEN);
