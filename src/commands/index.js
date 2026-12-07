const { REST, Routes } = require('discord.js');
const playCommands = require('./play');
const controlCommands = require('./controls');
const queueCommands = require('./queue');
const jtcCommands = require('./jtc');
const setPfpCommands = require('./setpfp');
const autofixCommands = require('./autofix');
const musicCommands = require('./music');
const vcAdminCommands = require('./vcAdmin');

const rawCommands = [
  ...playCommands,
  ...controlCommands,
  ...queueCommands,
  ...jtcCommands,
  ...setPfpCommands,
  ...autofixCommands,
  ...musicCommands,
  ...vcAdminCommands,
];

// Deduplicate by slash command name
const uniqueMap = new Map();
for (const cmd of rawCommands) {
  if (cmd?.data?.name) {
    uniqueMap.set(cmd.data.name, cmd);
  }
}
const allCommands = Array.from(uniqueMap.values());

/**
 * Clears duplicate global commands and syncs unique guild commands cleanly.
 */
async function syncGuildCommands(client, { token, clientId, guildIdFilter } = {}) {
  const rest = new REST({ version: '10' }).setToken(token);
  const body = allCommands.map((c) => c.data.toJSON());

  const existingGlobal = await rest
    .get(Routes.applicationCommands(clientId))
    .catch(() => []);
  let clearedGlobalCount = 0;

  if (Array.isArray(existingGlobal) && existingGlobal.length > 0) {
    await rest.put(Routes.applicationCommands(clientId), { body: [] });
    clearedGlobalCount = existingGlobal.length;
    console.log(`Cleared ${clearedGlobalCount} duplicate global command(s).`);
  }

  if (guildIdFilter) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildIdFilter), { body });
    console.log(`Synced ${body.length} guild slash commands for ${guildIdFilter}.`);
    return { commandCount: body.length, clearedGlobalCount, syncedGuilds: 1 };
  }

  let syncedGuilds = 0;
  for (const guild of client.guilds.cache.values()) {
    try {
      await rest.put(Routes.applicationGuildCommands(clientId, guild.id), { body });
      syncedGuilds++;
      console.log(`Synced ${body.length} instant slash commands in guild ${guild.name} (${guild.id}).`);
    } catch (err) {
      console.error(`Failed to sync commands in guild ${guild.id}:`, err.message);
    }
  }

  return { commandCount: body.length, clearedGlobalCount, syncedGuilds };
}

module.exports = {
  allCommands,
  syncGuildCommands,
};
