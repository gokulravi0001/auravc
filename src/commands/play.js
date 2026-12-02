const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { useMainPlayer, QueryType } = require('discord-player');
const { createQueuedEmbed, createErrorEmbed } = require('../utils/embeds');
const { ensureVoiceChannel } = require('../utils/voiceChecks');
const { getQueueNodeOptions } = require('../player/initPlayer');
const { refreshNowPlayingMessage } = require('../player/handleButtons');
const { resolvePlayableInput } = require('../utils/resolveQuery');

const playCommand = {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('Play music from YouTube, Spotify, SoundCloud, Apple Music, any link, or search')
    .addStringOption((opt) =>
      opt
        .setName('query')
        .setDescription('Song name or link (YouTube, Spotify, SoundCloud, Apple Music, direct URL)')
        .setRequired(true)
        .setAutocomplete(true)
    ),

  async autocomplete(interaction) {
    const query = interaction.options.getFocused();
    if (!query || query.trim().length < 2 || /^https?:\/\//i.test(query.trim())) {
      return interaction.respond([]);
    }

    try {
      const player = useMainPlayer();
      const results = await player.search(query, {
        searchEngine: QueryType.AUTO,
      });

      const choices = results.tracks.slice(0, 8).map((t) => {
        const label = `${t.title} — ${t.author} (${t.duration})`;
        return {
          name: label.length > 100 ? `${label.slice(0, 97)}...` : label,
          value: t.url.length <= 100 ? t.url : t.title.slice(0, 100),
        };
      });

      await interaction.respond(choices);
    } catch (err) {
      console.error('[Play Autocomplete Error]', err.message);
      await interaction.respond([]).catch(() => {});
    }
  },

  async execute(interaction) {
    const voiceChannel = await ensureVoiceChannel(interaction);
    if (!voiceChannel) return;

    const query = interaction.options.getString('query', true).trim();
    await interaction.deferReply();

    const player = useMainPlayer();

    try {
      const resolvedInput = await resolvePlayableInput(player, query, interaction.user);
      const { track, searchResult, queue } = await player.play(voiceChannel, resolvedInput, {
        requestedBy: interaction.user,
        nodeOptions: getQueueNodeOptions(interaction.channel),
      });

      const playlist = searchResult.playlist || null;
      const position = queue.tracks.size;

      await interaction.editReply({
        embeds: [createQueuedEmbed({ track, playlist, queue, position })],
      });

      // Refresh the active Now Playing embed so "Up Next" stays accurate
      if (queue.currentTrack && queue.currentTrack.id !== track.id) {
        await refreshNowPlayingMessage(queue);
      }
    } catch (err) {
      console.error('[Play Error]', err);
      await interaction.editReply({
        embeds: [
          createErrorEmbed(
            `Could not play **${query.slice(0, 80)}**.\n\`${err.message?.slice(0, 180) || 'Unknown error'}\``
          ),
        ],
      });
    }
  },
};

module.exports = [playCommand];
