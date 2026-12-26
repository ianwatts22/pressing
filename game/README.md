# Needledrop

A phone game in the style of music timeline party games. Everyone adds a playlist, the game shuffles them into one deck, and players take turns placing each song in their own timeline. One phone is the speaker and gets passed around.

It is separate from Pass the Set on purpose: it shares no code, accounts, API keys or deployment with `app/`.

## Rules

1. Everyone starts with one card and two tokens.
2. Play the song, tap the gap where it belongs, then tap it again to lock it in.
3. Another player can spend a token to steal it with a different gap. A correct steal wins the card, but only if the first answer was wrong.
4. With three or more players, guess whose playlist the song is from for a token. Anyone who has it counts. Your own songs earn nothing, and songs from the hits mix have no owner, so the game doesn't ask.
5. Naming the artist and title out loud earns a token. Skipping a song costs one.
6. First to the chosen number of cards wins. If the year shown is wrong, change it with − and + before moving on.

## Songs and years

| Source                                    | How it is read               | Audio               | Year                                          |
| ----------------------------------------- | ---------------------------- | ------------------- | --------------------------------------------- |
| SoundCloud playlist, artist or likes link | SoundCloud's embedded player | The embedded player | Release date, or upload date if there is none |
| Deezer playlist or album link             | Public Deezer API            | 30-second preview   | Earliest of Deezer and MusicBrainz            |
| Pasted “Artist - Title” lines             | Deezer search                | 30-second preview   | Earliest of Deezer and MusicBrainz            |

The deck takes one song from each player in turn. Each player's songs alternate between likely known ones (shared with someone else, or in their more played half) and deep cuts.

## Joining from another phone

"Invite friends" opens a room and shows a QR code. Friends add songs on their own phone, and the main phone picks them up within a few seconds. Anyone who joins after the game starts is told they are in the next one. Only the main phone holds the key that reads the room. The game itself stays in that phone's local storage.

`api/room.ts` is the whole backend: a Vercel function over a Neon Postgres project named `needledrop`, with the tables in `schema.sql`. Rooms stop working after 12 hours and are deleted when the next one opens.

## Before sharing it widely

This is a private, non-commercial prototype. Check the terms before a public release:

- [SoundCloud](https://developers.soundcloud.com/docs/api/terms-of-use) rules out using tracks in a game without licenses from the rights holders.
- [Deezer](https://developers.deezer.com/termsofuse) limits use to private and non-commercial, and rules out games that support a business.
- [Spotify](https://developer.spotify.com/policy) bans games outright, so Spotify links are refused.

## Develop

`pnpm install`, `pnpm dev`, then open http://localhost:4360. Inviting friends needs `DATABASE_URL`, which is set in the Vercel project. `pnpm test` checks the rules. With the dev server running, `pnpm test:phone` joins from two more phones and plays a whole game at phone size against the live services. It needs Playwright and Chromium. Set `SHOTS=folder` to save screenshots.
