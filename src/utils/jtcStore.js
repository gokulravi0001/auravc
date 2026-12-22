const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'jtc.json');

function ensureStoreFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(
      STORE_PATH,
      JSON.stringify({ guilds: {}, tempChannels: {}, disabledGuilds: {} }, null, 2)
    );
  }
}

function readStore() {
  ensureStoreFile();
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      guilds: parsed.guilds || {},
      tempChannels: parsed.tempChannels || {},
      disabledGuilds: parsed.disabledGuilds || {},
    };
  } catch {
    return { guilds: {}, tempChannels: {}, disabledGuilds: {} };
  }
}

function writeStore(data) {
  ensureStoreFile();
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2));
}

function getGuildJtc(guildId) {
  const store = readStore();
  return store.guilds[guildId] || null;
}

function setGuildJtc(guildId, config) {
  const store = readStore();
  store.guilds[guildId] = config;
  delete store.disabledGuilds[guildId];
  writeStore(store);
  return config;
}

function removeGuildJtc(guildId) {
  const store = readStore();
  const existed = Boolean(store.guilds[guildId]);
  delete store.guilds[guildId];
  store.disabledGuilds[guildId] = true;
  writeStore(store);
  return existed;
}

function isGuildJtcDisabled(guildId) {
  const store = readStore();
  return Boolean(store.disabledGuilds[guildId]);
}

function addTempChannel(channelId, ownerId, guildId, meta = {}) {
  const store = readStore();
  const record = {
    ownerId,
    guildId,
    panelMessageId: meta.panelMessageId || null,
    locked: Boolean(meta.locked),
    hidden: Boolean(meta.hidden),
    createdAt: Date.now(),
  };
  store.tempChannels[channelId] = record;
  writeStore(store);
  return record;
}

function getTempChannel(channelId) {
  const store = readStore();
  return store.tempChannels[channelId] || null;
}

function updateTempChannel(channelId, patch = {}) {
  const store = readStore();
  const existing = store.tempChannels[channelId];
  if (!existing) return null;
  store.tempChannels[channelId] = { ...existing, ...patch };
  writeStore(store);
  return store.tempChannels[channelId];
}

function getAllTempChannels() {
  return readStore().tempChannels;
}

function isTempChannel(channelId) {
  const store = readStore();
  return Boolean(store.tempChannels[channelId]);
}

function removeTempChannel(channelId) {
  const store = readStore();
  if (!store.tempChannels[channelId]) return false;
  delete store.tempChannels[channelId];
  writeStore(store);
  return true;
}

module.exports = {
  getGuildJtc,
  setGuildJtc,
  removeGuildJtc,
  isGuildJtcDisabled,
  addTempChannel,
  getTempChannel,
  updateTempChannel,
  getAllTempChannels,
  isTempChannel,
  removeTempChannel,
};
