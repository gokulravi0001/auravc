const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const VC_STORE_PATH = path.join(DATA_DIR, 'vcState.json');

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(VC_STORE_PATH)) {
    fs.writeFileSync(VC_STORE_PATH, JSON.stringify({}, null, 2));
  }
}

function readAll() {
  ensureStore();
  try {
    return JSON.parse(fs.readFileSync(VC_STORE_PATH, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeAll(data) {
  ensureStore();
  fs.writeFileSync(VC_STORE_PATH, JSON.stringify(data, null, 2));
}

function getActiveVc(guildId) {
  const all = readAll();
  return all[guildId] || null;
}

function getAllActiveVcs() {
  return readAll();
}

function setActiveVc(guildId, voiceChannelId, textChannelId) {
  const all = readAll();
  all[guildId] = { voiceChannelId, textChannelId };
  writeAll(all);
}

function removeActiveVc(guildId) {
  const all = readAll();
  if (!(guildId in all)) return;
  delete all[guildId];
  writeAll(all);
}

module.exports = {
  getActiveVc,
  getAllActiveVcs,
  setActiveVc,
  removeActiveVc,
};
