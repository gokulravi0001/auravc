const playCommands = require('./play');
const controlCommands = require('./controls');
const queueCommands = require('./queue');
const jtcCommands = require('./jtc');

const allCommands = [...playCommands, ...controlCommands, ...queueCommands, ...jtcCommands];

module.exports = {
  allCommands,
};
