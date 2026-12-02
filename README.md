# Aura VC — Discord Music Bot

A user-friendly Discord music bot built with `discord.js` v14 and `discord-player` v7, featuring interactive **Now Playing** embeds, live progress bars, 1-click button controls, and support for **YouTube, Spotify, SoundCloud, Apple Music, Vimeo, direct audio links, and live search autocomplete**.

## Features

- **Any Link or Search**: Play tracks & playlists from YouTube, Spotify, SoundCloud, Apple Music, Vimeo, direct `.mp3`/`.wav`/`.ogg` URLs, or type a song name with live `/play` autocomplete.
- **User-Friendly Embeds**:
  - Live progress bar (`🔘`), source badge, artist, duration, requester, volume, loop mode, and **Up Next** preview.
  - Interactive buttons right under Now Playing: `Prev`, `Pause/Resume`, `Skip`, `Loop` (Off → Track → Queue → Autoplay), `Stop`, `-10%`, `+10%`, `Shuffle`, `Queue` (ephemeral peek), and `Refresh`.
  - Paginated `/queue` view with `Previous` / `Next` buttons.
- **Audio Filters**: Bass Boost, Nightcore, Vaporwave, 8D Audio, Karaoke via `/filter`.
- **Zero External FFmpeg Setup**: Bundles `ffmpeg-static` and `mediaplex` out of the box.

## Setup

1. **Create a Discord Bot** at the [Discord Developer Portal](https://discord.com/developers/applications):
   - Create an Application → **Bot** → copy the **Token**.
   - Copy the **Application ID** (Client ID) from **General Information**.
   - Under **OAuth2 → URL Generator**, select `bot` and `applications.commands`, then grant **Connect**, **Speak**, **Send Messages**, and **Embed Links**, and invite the bot to your server.

2. **Configure `.env`**:
   Copy `.env.example` to `.env` and fill in your credentials:
   ```env
   DISCORD_TOKEN=your_discord_bot_token_here
   CLIENT_ID=your_application_client_id_here
   GUILD_ID=
   DEFAULT_VOLUME=80
   ```
   *(Tip: Putting your server's ID in `GUILD_ID` registers slash commands instantly; leaving it blank registers globally.)*

3. **Start the bot**:
   ```bash
   npm start
   ```
