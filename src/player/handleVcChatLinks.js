const { useMainPlayer } = require('discord-player');
const { getQueueNodeOptions } = require('./initPlayer');
const { refreshNowPlayingMessage } = require('./handleButtons');
const { createQueuedEmbed, createErrorEmbed } = require('../utils/embeds');
const { resolvePlayableInput } = require('../utils/resolveQuery');
const { setActiveVc } = require('../utils/vcStore');

const MUSIC_URL_REGEX =
  /https?:\/\/(?:www\.|m\.|music\.|open\.)?(?:youtube\.com|youtu\.be|spotify\.com|spotify\.link|soundcloud\.com|music\.apple\.com|vimeo\.com|jiosaavn\.com)\/[^\s<>()]+|https?:\/\/[^\s<>()]+\.(?:mp3|wav|ogg|flac|m4a)(?:\?[^\s<>()]*)?/i;

/**
 * Automatically plays YouTube, Spotify, or supported music links posted in a VC's text chat.
 */
async function handleVcChatMessage(message) {
  if (message.author.bot || !message.guild) return;
  if (!message.channel?.isVoiceBased()) return;

  const match = message.content?.match(MUSIC_URL_REGEX);
  if (!match) return;

  // Only trigger when the sender is connected to that voice channel
  const memberVc = message.member?.voice?.channel;
  if (!memberVc || memberVc.id !== message.channel.id) return;

  const botChannel = message.guild.members.me?.voice?.channel;
  if (botChannel && botChannel.id !== memberVc.id) {
    await message
      .reply({
        embeds: [createErrorEmbed(`I am already playing in **${botChannel.name}**. Join me there!`)],
      })
      .catch(() => {});
    return;
  }

  const url = match[0];
  const player = useMainPlayer();

  await message.react('⏳').catch(() => {});

  try {
    setActiveVc(message.guild.id, memberVc.id, message.channel.id);
    const existingQueue = player.nodes.get(message.guild.id);
    if (existingQueue && !existingQueue.deleted) {
      existingQueue.metadata = {
        ...(existingQueue.metadata || {}),
        channel: message.channel,
      };
    }
    const resolvedInput = await resolvePlayableInput(player, url, message.author);
    const { track, searchResult, queue } = await player.play(memberVc, resolvedInput, {
      requestedBy: message.author,
      nodeOptions: getQueueNodeOptions(message.channel),
    });

    await message.reactions.cache.get('⏳')?.users.remove(message.client.user.id).catch(() => {});
    await message.react('✅').catch(() => {});

    const playlist = searchResult.playlist || null;
    if (queue.currentTrack && queue.currentTrack.id !== track.id) {
      await message
        .reply({
          embeds: [
            createQueuedEmbed({
              track,
              playlist,
              queue,
              position: queue.tracks.size,
            }),
          ],
        })
        .catch(() => {});
      await refreshNowPlayingMessage(queue);
    } else if (playlist) {
      await message
        .reply({
          embeds: [
            createQueuedEmbed({
              track,
              playlist,
              queue,
              position: 0,
            }),
          ],
        })
        .catch(() => {});
    }
  } catch (err) {
    console.error('[VC Chat Link Play Error]', err.message);
    await message.reactions.cache.get('⏳')?.users.remove(message.client.user.id).catch(() => {});
    await message.react('❌').catch(() => {});
    await message
      .reply({
        embeds: [
          createErrorEmbed(
            `Could not play that link.\n\`${err.message?.slice(0, 180) || 'Unknown error'}\``
          ),
        ],
      })
      .catch(() => {});
  }
}

module.exports = {
  handleVcChatMessage,
  MUSIC_URL_REGEX,
};
