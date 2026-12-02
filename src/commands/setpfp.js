const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  MessageFlags,
  EmbedBuilder,
} = require('discord.js');
const { createInfoEmbed, createErrorEmbed, COLORS } = require('../utils/embeds');

const MAX_AVATAR_BYTES = 8 * 1024 * 1024;

async function fetchImageBuffer(imageUrl) {
  const res = await fetch(imageUrl, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    throw new Error(`Image download failed (HTTP ${res.status})`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType && !contentType.startsWith('image/')) {
    throw new Error('The provided link does not point to a valid image.');
  }

  const arrayBuffer = await res.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_AVATAR_BYTES) {
    throw new Error('Image is too large (max 8 MB).');
  }

  return Buffer.from(arrayBuffer);
}

const setPfpCommand = {
  data: new SlashCommandBuilder()
    .setName('setpfp')
    .setDescription('Set a custom server avatar (PFP) for the bot (Server Owner only)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addAttachmentOption((opt) =>
      opt
        .setName('image')
        .setDescription('Upload an image or GIF for the bot avatar')
    )
    .addStringOption((opt) =>
      opt
        .setName('url')
        .setDescription('Or paste a direct image URL (https://...)')
    )
    .addBooleanOption((opt) =>
      opt
        .setName('reset')
        .setDescription('Set to True to reset back to the default bot avatar')
    ),

  async execute(interaction) {
    if (interaction.user.id !== interaction.guild.ownerId) {
      return interaction.reply({
        embeds: [createErrorEmbed('Only the **Server Owner** can use `/setpfp`.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    const attachment = interaction.options.getAttachment('image');
    const urlInput = interaction.options.getString('url')?.trim();
    const reset = interaction.options.getBoolean('reset');

    if (!reset && !attachment && !urlInput) {
      return interaction.reply({
        embeds: [
          createErrorEmbed(
            'Provide an **`image`** attachment, an image **`url`**, or set **`reset: True`**.'
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply();

    try {
      if (reset) {
        const updated = await interaction.guild.members.editMe({
          avatar: null,
          reason: `Bot server PFP reset by owner ${interaction.user.tag}`,
        });

        const embed = createInfoEmbed(
          '🔄 Server PFP Reset',
          `Reset the bot's avatar in **${interaction.guild.name}** back to default.`,
          COLORS.PRIMARY
        ).setThumbnail(updated.displayAvatarURL({ size: 256 }));

        return interaction.editReply({ embeds: [embed] });
      }

      const targetUrl = attachment ? attachment.url : urlInput;
      if (!/^https?:\/\//i.test(targetUrl)) {
        return interaction.editReply({
          embeds: [createErrorEmbed('Please provide a valid `http://` or `https://` image URL.')],
        });
      }

      if (attachment?.contentType && !attachment.contentType.startsWith('image/')) {
        return interaction.editReply({
          embeds: [createErrorEmbed('The uploaded file must be an image (PNG, JPG, WEBP, or GIF).')],
        });
      }

      const avatarBuffer = await fetchImageBuffer(targetUrl);
      const updated = await interaction.guild.members.editMe({
        avatar: avatarBuffer,
        reason: `Bot server PFP updated by owner ${interaction.user.tag}`,
      });

      const embed = new EmbedBuilder()
        .setColor(COLORS.ADDED)
        .setTitle('✅ Bot Server PFP Updated')
        .setDescription(
          `Updated the bot's avatar for **${interaction.guild.name}**!`
        )
        .setThumbnail(updated.displayAvatarURL({ size: 512 }))
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    } catch (err) {
      console.error('[SetPFP Error]', err);
      const msg = err.message?.includes('rate') || err.code === 50035
        ? err.message
        : err.message || 'Could not update the bot avatar.';
      return interaction.editReply({
        embeds: [createErrorEmbed(`Failed to update bot PFP:\n\`${msg.slice(0, 180)}\``)],
      });
    }
  },
};

module.exports = [setPfpCommand];
