const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { useMainPlayer, QueryType, SearchResult } = require('discord-player');
const { createQueuedEmbed, createErrorEmbed } = require('../utils/embeds');
const { ensureVoiceChannel } = require('../utils/voiceChecks');
const { getQueueNodeOptions } = require('../player/initPlayer');
const { refreshNowPlayingMessage } = require('../player/handleButtons');
const { resolvePlayableInput } = require('../utils/resolveQuery');
const { setActiveVc } = require('../utils/vcStore');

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
      // Prefer Spotify catalog if credentials are configured, else fast Studio/JioSaavn + SoundCloud/YT fallback
      let results = await player
        .search(query, { searchEngine: QueryType.SPOTIFY_SEARCH })
        .catch(() => null);

      if (!results || results.tracks.length === 0) {
        results = await player.search(query, {
          searchEngine: QueryType.AUTO,
        });
      }

      const choices = results.tracks.slice(0, 8).map((t) => {
        const label = `${t.title} — ${t.author} (${t.duration})`;
        let value = t.url;
        if (value.length > 100) {
          value = t.metadata?.saavnId
            ? `saavn:${t.metadata.saavnId}`
            : `${t.title} ${t.author}`.slice(0, 100);
        }
        return {
          name: label.length > 100 ? `${label.slice(0, 97)}...` : label,
          value,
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
      const searchResult =
        resolvedInput instanceof SearchResult
          ? resolvedInput
          : await player.search(resolvedInput, { requestedBy: interaction.user });

      if (!searchResult || searchResult.isEmpty()) {
        return interaction.editReply({
          embeds: [createErrorEmbed(`No tracks found for **${query.slice(0, 80)}**.`)],
        });
      }

      const firstTrack = searchResult.tracks[0];
      const playlist = searchResult.playlist || null;
      const existingQueue = player.nodes.get(interaction.guildId);
      const estimatedPosition = existingQueue?.currentTrack ? existingQueue.tracks.size + 1 : 0;

      // Reply immediately so Discord never gets stuck on "is thinking..."
      await interaction.editReply({
        embeds: [
          createQueuedEmbed({
            track: firstTrack,
            playlist,
            queue: existingQueue || { tracks: { size: searchResult.tracks.length - 1 } },
            position: estimatedPosition,
          }),
        ],
      });

      setActiveVc(interaction.guildId, voiceChannel.id, interaction.channelId);
      if (existingQueue && !existingQueue.deleted) {
        existingQueue.metadata = {
          ...(existingQueue.metadata || {}),
          channel: interaction.channel,
        };
      }

      const { track, queue } = await player.play(voiceChannel, searchResult, {
        requestedBy: interaction.user,
        nodeOptions: getQueueNodeOptions(interaction.channel),
      });

      if (queue.currentTrack && queue.currentTrack.id !== track.id) {
        await refreshNowPlayingMessage(queue);
      }
    } catch (err) {
      console.error('[Play Error]', err);
      const errorEmbed = createErrorEmbed(
        `Could not play **${query.slice(0, 80)}**.\n\`${err.message?.slice(0, 180) || 'Unknown error'}\``
      );
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ embeds: [errorEmbed] }).catch(() => {});
      } else {
        await interaction.reply({ embeds: [errorEmbed], flags: MessageFlags.Ephemeral }).catch(() => {});
      }
    }
  },
};

module.exports = [playCommand];
