# Needledrop

A phone game in the style of music timeline party games. Everyone adds a playlist, the game shuffles them into one deck, and players take turns placing each song in their own timeline. One phone is the speaker and gets passed around.

It is separate from Pass the Set on purpose: it shares no code, accounts, API keys or deployment with `app/`.

## Rules

1. Everyone starts with one card and two tokens.
2. Play the song, tap the gap where it belongs, then lock it in.
3. Another player can spend a token to steal it with a different gap. A correct steal wins the card, but only if the first answer was wrong.
4. Naming the artist and title out loud earns a token. Skipping a song costs one.
5. First to the chosen number of cards wins. If the year shown is wrong, change it with − and + before moving on.

## Songs and years

| Source                                    | How it is read               | Audio               | Year                                          |
| ----------------------------------------- | ---------------------------- | ------------------- | --------------------------------------------- |
| SoundCloud playlist, artist or likes link | SoundCloud's embedded player | The embedded player | Release date, or upload date if there is none |
| Deezer playlist or album link             | Public Deezer API            | 30-second preview   | Earliest of Deezer and MusicBrainz            |
| Pasted “Artist - Title” lines             | Deezer search                | 30-second preview   | Earliest of Deezer and MusicBrainz            |

There is no backend. Players and the current game stay in the phone's local storage.

## Before sharing it widely

This is a private, non-commercial prototype. Check the terms before a public release:

- [SoundCloud](https://developers.soundcloud.com/docs/api/terms-of-use) rules out using tracks in a game without licenses from the rights holders.
- [Deezer](https://developers.deezer.com/termsofuse) limits use to private and non-commercial, and rules out games that support a business.
- [Spotify](https://developer.spotify.com/policy) bans games outright, so Spotify links are refused.

## Develop

`pnpm install`, `pnpm dev`, then open http://localhost:4360. `pnpm test` checks the rules. With the dev server running, `pnpm test:phone` plays a whole game at phone size against the live services. It needs Playwright and Chromium. Set `SHOTS=folder` to save screenshots.
