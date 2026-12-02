const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'jtc.json');

function ensureStoreFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, JSON.stringify({ guilds: {}, tempChannels: {} }, null, 2));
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
    };
  } catch {
    return { guilds: {}, tempChannels: {} };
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
  writeStore(store);
  return config;
}

function removeGuildJtc(guildId) {
  const store = readStore();
  const existed = Boolean(store.guilds[guildId]);
  delete store.guilds[guildId];
  writeStore(store);
  return existed;
}

function addTempChannel(channelId, ownerId, guildId) {
  const store = readStore();
  store.tempChannels[channelId] = { ownerId, guildId };
  writeStore(store);
}

function isTempChannel(channelId) {
  const store = readStore();
  return Boolean(store.tempChannels[channelId]);
}

function removeTempChannel(channelId) {
  const store = readStore();
  delete store.tempChannels[channelId];
  writeStore(store);
}

module.exports = {
  getGuildJtc,
  setGuildJtc,
  removeGuildJtc,
  addTempChannel,
  isTempChannel,
  removeTempChannel,
};
