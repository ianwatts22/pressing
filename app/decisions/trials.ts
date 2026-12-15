import type { DecisionTrack } from './index'

// Fictional recordings. Never construct this list from user imports or provider results.
type Fields = Partial<
  Pick<DecisionTrack, 'title' | 'artist' | 'album' | 'seconds' | 'explicit' | 'available' | 'compilation'>
>
function trial(
  topic: string,
  note: string,
  source: Fields,
  one: Fields,
  two: Fields,
  expected: 'a' | 'b' | null,
) {
  const base: DecisionTrack = {
    origin: 'synthetic',
    id: 'source',
    title: 'Pearl Relay',
    artist: 'Nera Vale',
    album: 'Ochre Transit',
    albumArtist: 'Nera Vale',
    seconds: 246,
    explicit: false,
    isrc: 'ZZQZX2600042',
  }
  const original = { ...base, ...source }
  return {
    topic,
    note,
    source: original,
    candidates: [
      { ...original, ...one, id: 'a' },
      { ...original, ...two, id: 'b' },
    ],
    expected,
  }
}
const mix = { title: 'Pearl Relay (Kivo Remix)' }
const remix = { title: 'Pearl Relay - Kivo Remix', artist: 'Nera Vale;Kivo' }
const dub = { ...remix, title: 'Pearl Relay - Kivo Dub' }
const guest = { title: 'Pearl Relay (feat. Orra)' }
const duo = { artist: 'Nera Vale;Orra', title: 'Pearl Relay' }
const edit = { title: 'Pearl Relay (Radio Edit)' }
const live = { title: 'Pearl Relay (Live)' }
const hits = { album: 'Best Pool Hits', compilation: true }
export const trials = [
  trial(
    'Remixer',
    'Kivo is credited in both remix titles. A dub is a different version.',
    mix,
    remix,
    dub,
    'a',
  ),
  trial(
    'Extended mix',
    'Keep the extended mix even when the shorter edit has the same length.',
    { title: 'Pearl Relay (Kivo Extended Mix)' },
    remix,
    { ...remix, title: 'Pearl Relay - Kivo Extended Mix' },
    'b',
  ),
  trial(
    'Remixer',
    'The remix credit moves into the artist field as well. The other mix credits a different person.',
    mix,
    { artist: 'Nera Vale;Sennu', title: 'Pearl Relay - Sennu Remix' },
    remix,
    'b',
  ),
  trial(
    'Remixer duo',
    'A single artist name can contain an ampersand.',
    { title: 'Pearl Relay (Ari & Odo Remix)' },
    { title: 'Pearl Relay - Ari & Odo Remix', artist: 'Nera Vale;Ari & Odo' },
    { title: 'Pearl Relay - Ari Remix', artist: 'Nera Vale;Ari' },
    'a',
  ),
  trial(
    'Co-leads',
    'The two collaborators trade places on the same album.',
    { artist: 'Orra;Nera Vale' },
    duo,
    { artist: 'Nera Vale;Kivo' },
    'a',
  ),
  trial(
    'Guest',
    'The guest moves from the title into a structured credit.',
    guest,
    { artist: 'Nera Vale;Orrin', title: 'Pearl Relay' },
    duo,
    'b',
  ),
  trial(
    'Guest',
    'The repeated credit is harmless. The other release is a compilation.',
    guest,
    { artist: duo.artist },
    { ...duo, ...hits },
    'a',
  ),
  trial(
    'Guest',
    'Keep both co-leads and the guest.',
    { ...guest, artist: 'Nera Vale & Olis' },
    duo,
    { title: 'Pearl Relay', artist: 'Nera Vale;Olis;Orra' },
    'b',
  ),
  trial(
    'Guest',
    'The single also repeats the guest in the album name.',
    { ...guest, album: 'Pearl Relay (feat. Orra) - Single' },
    { ...duo, album: 'Pearl Relay' },
    { ...duo, ...hits },
    'a',
  ),
  trial(
    'Punctuation',
    'Apostrophes and accents change across storefronts.',
    { artist: "Néra V'ale" },
    live,
    { artist: 'Nera Vale' },
    'b',
  ),
  trial(
    'Version',
    'The studio version has the same duration. Keep the live cut.',
    live,
    { title: 'Pearl Relay' },
    { title: 'Pearl Relay - Live' },
    'b',
  ),
  trial(
    'Version',
    'A radio edit is different from an extended mix.',
    edit,
    { title: 'Pearl Relay - Radio Edit' },
    { title: 'Pearl Relay - Extended Mix' },
    'a',
  ),
  trial('Album', 'Use the original release when the alternative is a compilation.', {}, hits, {}, 'b'),
  trial(
    'Rating',
    'Preserve the explicit recording in a playlist transfer.',
    { explicit: true },
    {},
    { explicit: false },
    'a',
  ),
  trial('Availability', 'Only one copy is playable.', {}, { available: false }, {}, 'b'),
  trial(
    'Length',
    'A one millisecond difference is rounding. Forty seconds needs review.',
    {},
    { seconds: 245.999 },
    { seconds: 206 },
    'a',
  ),
  trial(
    'Wrong mix',
    'Neither the dub nor the original is the named remix.',
    mix,
    dub,
    { title: 'Pearl Relay' },
    null,
  ),
  trial(
    'Guest conflict',
    'Both listings omit the specified guest.',
    guest,
    { title: 'Pearl Relay' },
    { title: 'Pearl Relay', artist: 'Nera Vale;Sennu' },
    null,
  ),
  trial(
    'Extra artists',
    'Neither extra guest is explained by the source.',
    {},
    duo,
    { artist: 'Nera Vale;Sennu' },
    null,
  ),
  trial('Ambiguous', 'The candidates have identical visible evidence.', mix, remix, remix, null),
  trial(
    'Wrong album',
    'Both releases are unrelated compilations.',
    {},
    hits,
    { album: 'Sunset Anthems', compilation: true },
    null,
  ),
  trial(
    'Wrong rating',
    'Both copies have a different content rating.',
    { explicit: true },
    { explicit: false },
    { explicit: false, ...edit },
    null,
  ),
  trial(
    'Guest roles',
    'The lead and guest swap roles or the guest changes.',
    guest,
    { title: 'Pearl Relay (feat. Nera Vale)', artist: 'Orra' },
    { title: 'Pearl Relay (feat. Olis)' },
    null,
  ),
  trial(
    'Mixed cut',
    'Neither a DJ mix excerpt nor a dub matches the standalone remix.',
    mix,
    { ...remix, title: 'Pearl Relay - Kivo Remix (Mixed)' },
    dub,
    null,
  ),
  trial(
    'Availability',
    'The album copy is unavailable and the other is a different version.',
    {},
    { available: false },
    live,
    null,
  ),
  trial(
    'Ambiguous',
    'The same remix appears on two unrelated albums. Neither matches the source release.',
    mix,
    { ...remix, album: 'Cloud Margin' },
    { ...remix, album: 'Mooring Signal' },
    null,
  ),
]
