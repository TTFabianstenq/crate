![Crate, a free music app for Windows](site/preview.png)

# Crate

A free music app for Windows. No ads of its own, no tracking, and no account needed.

![Crate's home page](site/img/night.webp)

**[Download Crate](https://trycrate.vercel.app)** (Windows 10 and 11, early beta)

## What it does

- About 34,000 songs ready to play, plus any YouTube or SoundCloud link you paste
- Import your playlists and liked songs from Spotify
- Uses less PC resources than Spotify in our own test
- Change the colours, layout and font, or pick a ready-made theme
- Sort playlists into folders and see your listening history and stats
- Share playlists, and show what you're playing on Discord

Music plays through the official YouTube and SoundCloud players. Crate doesn't store or upload any songs. YouTube's player can show its own ads.

## Can I use this code?

You can read it, but you can't reuse it. The code is public so you can see what Crate does on your PC. It isn't open source. See [LICENSE](LICENSE).

## What's in here

| File | What it is |
| --- | --- |
| `crate.html` | The whole app: pages, player and looks |
| `server.js` | The small server that runs on your own PC and saves your library there |
| `songs.js` | Song facts from Wikidata (CC0) |
| `desktop/` | The Windows app and its installer |
| `online/` | The rules for who can change online profiles |
| `site/` | The website |

This copy leaves out Crate's own online key, so new accounts and online profiles are off in it. The official download has them.

## Found a bug?

Open **About Crate** in the app and press **Send feedback**, or open an issue here.

Crate is an independent app. It is not made by or connected to Spotify, YouTube, SoundCloud, Discord, Apple or Rockstar Games.
