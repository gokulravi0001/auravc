const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const VC_MOD_PATH = path.join(DATA_DIR, 'vcMod.json');

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(VC_MOD_PATH)) {
    fs.writeFileSync(VC_MOD_PATH, JSON.stringify({ bans: {} }, null, 2));
  }
}

function readStore() {
  ensureStore();
  try {
    const parsed = JSON.parse(fs.readFileSync(VC_MOD_PATH, 'utf8'));
    return { bans: parsed?.bans || {} };
  } catch {
    return { bans: {} };
  }
}

function writeStore(data) {
  ensureStore();
  fs.writeFileSync(VC_MOD_PATH, JSON.stringify(data, null, 2));
}

function addVcBan(guildId, userId, channelId = '*', meta = {}) {
  const store = readStore();
  if (!store.bans[guildId]) store.bans[guildId] = {};
  if (!store.bans[guildId][userId]) store.bans[guildId][userId] = {};

  store.bans[guildId][userId][channelId || '*'] = {
    reason: meta.reason || 'No reason provided',
    moderatorId: meta.moderatorId || null,
    createdAt: Date.now(),
  };
  writeStore(store);
}

function removeVcBan(guildId, userId, channelId = null) {
  const store = readStore();
  const userBans = store.bans[guildId]?.[userId];
  if (!userBans) return false;

  if (channelId) {
    if (!userBans[channelId]) return false;
    delete userBans[channelId];
    if (Object.keys(userBans).length === 0) {
      delete store.bans[guildId][userId];
    }
  } else {
    delete store.bans[guildId][userId];
  }

  writeStore(store);
  return true;
}

function isVcBanned(guildId, userId, channelId) {
  const store = readStore();
  const userBans = store.bans[guildId]?.[userId];
  if (!userBans) return false;
  return Boolean(userBans['*'] || (channelId && userBans[channelId]));
}

module.exports = {
  addVcBan,
  removeVcBan,
  isVcBanned,
};
