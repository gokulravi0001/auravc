const fs = require('node:fs');
const path = require('node:path');
const { Routes } = require('discord.js');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const VC_MOD_PATH = path.join(DATA_DIR, 'vcMod.json');

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(VC_MOD_PATH)) {
    fs.writeFileSync(VC_MOD_PATH, JSON.stringify({ bans: {}, statuses: {} }, null, 2));
  }
}

function readStore() {
  ensureStore();
  try {
    const parsed = JSON.parse(fs.readFileSync(VC_MOD_PATH, 'utf8'));
    return {
      bans: parsed?.bans || {},
      statuses: parsed?.statuses || {},
    };
  } catch {
    return { bans: {}, statuses: {} };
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

function setVcStatus(guildId, channelId, status, moderatorId = null) {
  const store = readStore();
  if (!store.statuses[guildId]) store.statuses[guildId] = {};
  store.statuses[guildId][channelId] = {
    status: String(status).trim().slice(0, 500),
    moderatorId,
    updatedAt: Date.now(),
  };
  writeStore(store);
}

function removeVcStatus(guildId, channelId) {
  const store = readStore();
  const guildStatuses = store.statuses[guildId];
  if (!guildStatuses?.[channelId]) return false;

  delete guildStatuses[channelId];
  if (Object.keys(guildStatuses).length === 0) {
    delete store.statuses[guildId];
  }
  writeStore(store);
  return true;
}

function getVcStatus(guildId, channelId) {
  const store = readStore();
  return store.statuses[guildId]?.[channelId] || null;
}

function getAllVcStatuses() {
  return readStore().statuses;
}

async function applyVcStatus(client, channelId, status) {
  const cleanStatus = status ? String(status).trim().slice(0, 500) : '';
  return client.rest.put(Routes.channelVoiceStatus(channelId), {
    body: { status: cleanStatus },
  });
}

async function restoreVcStatusIfSaved(client, guildId, channelId) {
  const entry = getVcStatus(guildId, channelId);
  if (!entry?.status) return false;

  try {
    await applyVcStatus(client, channelId, entry.status);
    return true;
  } catch (err) {
    // 10003 = Unknown Channel (deleted)
    if (err?.code === 10003) {
      removeVcStatus(guildId, channelId);
    } else {
      console.warn(`[VC Status Restore] (${guildId}/${channelId}):`, err.message);
    }
    return false;
  }
}

async function restoreAllVcStatuses(client) {
  const all = getAllVcStatuses();
  for (const [guildId, channels] of Object.entries(all)) {
    if (!client.guilds.cache.has(guildId)) continue;
    for (const channelId of Object.keys(channels || {})) {
      await restoreVcStatusIfSaved(client, guildId, channelId);
    }
  }
}

module.exports = {
  addVcBan,
  removeVcBan,
  isVcBanned,
  setVcStatus,
  removeVcStatus,
  getVcStatus,
  getAllVcStatuses,
  applyVcStatus,
  restoreVcStatusIfSaved,
  restoreAllVcStatuses,
};
