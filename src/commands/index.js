const playCommands = require('./play');
const controlCommands = require('./controls');
const queueCommands = require('./queue');
const jtcCommands = require('./jtc');
const setPfpCommands = require('./setpfp');

const allCommands = [
  ...playCommands,
  ...controlCommands,
  ...queueCommands,
  ...jtcCommands,
  ...setPfpCommands,
];

module.exports = {
  allCommands,
};
