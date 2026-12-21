import { accountUrl, hasAccounts } from './accountLinks'
import { MusicHome } from './MusicHome'
import { useEffect, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  AudioWaveform,
  Disc3,
  Plus,
  CassetteTape,
  AudioLines,
} from 'lucide-react'
import { siSpotify, siApplemusic, siSoundcloud, siYoutubemusic, type SimpleIcon } from 'simple-icons'

function Service({ icon, label }: { icon: SimpleIcon; label: string }) {
  return (
    <b className="service">
      <svg viewBox="0 0 24 24" role="img" aria-label={label} fill={'#' + icon.hex}>
        <path d={icon.path} />
      </svg>
      {label}
    </b>
  )
}

export const faq = hasAccounts
  ? ([
      [
        'How does playlist sync work?',
        'Pick an Apple Music playlist or a Spotify playlist you own. We’ll suggest a match by name. Confirm the pair to add verified songs in both directions daily. Existing tracks, order and artwork stay in place.',
      ],
      [
        'Will cleanup delete anything?',
        'No. Compare duplicate recordings, artist albums and compilation copies, and see where each track appears in your playlists.',
      ],
      [
        'Who can connect music accounts?',
        'Sync and cleanup are in private beta for accounts with linked music services. Anyone can try the demo or share a DJ tracklist.',
      ],
    ] as const)
  : ([
      [
        'Can I sync Spotify and Apple Music playlists?',
        'You can compare exports and download a sync plan. See existing syncs in My account. Starting a new automatic sync isn’t available here yet.',
      ],
      [
        'How do you catch duplicates and wrong versions?',
        'We compare recording codes, credits, album titles, durations and version labels when available. We look for a copy you’ve saved and flag uncertain matches for review.',
      ],
      [
        'What files can I use?',
        'Bring a CSV, TSV, JSON or text export. You can also paste one artist and title per line, with optional timestamps for DJ sets.',
      ],
      [
        'Can I share a playlist or DJ set?',
        'Yes. Share a snapshot or publish updates to the same link. Anyone with the link can read and copy the tracklist for 30 days. You can revoke it sooner from Saved links in the same browser.',
      ],
      [
        'Who can see my library?',
        'Your library export and release choices stay in your browser. A shared link includes the tracklist you choose to publish.',
      ],
    ] as const)

const brands = [
  { name: 'Pass the Set', icon: Disc3, style: 'record' },
  { name: 'SameTape', icon: CassetteTape, style: 'tape' },
  { name: 'Mixspool', icon: AudioLines, style: 'club' },
] as const

function Artwork({ style }: { style: string }) {
  if (style === 'tape')
    return (
      <div className="tape-case">
        <div className="tape-paper">
          <b>A</b>
          <em>After hours</em>
          <div className="tape-window">
            <i />
            <span />
            <i />
          </div>
          <div className="tape-stamp">NORMAL BIAS　 /　 C–60　　STEREO</div>
        </div>
        <div className="tape-bottom">●　⁃　　 ⁃　●</div>
      </div>
    )
  return (
    <>
      <div className="vinyl">
        <div />
      </div>
      <div className="jacket">
        <svg viewBox="0 0 400 400" aria-hidden>
          <defs>
            <filter id="grain">
              <feTurbulence type="fractalNoise" baseFrequency=".75" numOctaves="3" stitchTiles="stitch" />
            </filter>
          </defs>
          <g fontWeight="600" fontFamily="monospace" fontSize="12" fill="currentColor">
            <text x="24" y="34">
              VOL. 01
            </text>
            <text x="376" y="34" textAnchor="end">
              STEREO
            </text>
          </g>
          {style === 'club' ? (
            <g fill="none" stroke="currentColor" strokeWidth="2">
              {Array.from({ length: 36 }, (_, i) => (
                <ellipse
                  key={i}
                  cx="200"
                  cy="178"
                  rx="134"
                  ry="46"
                  transform={'rotate(' + i * 5 + ' 200 178)'}
                />
              ))}
            </g>
          ) : (
            <g>
              <circle cx="200" cy="175" r="117" fill="var(--hot)" />
              {Array.from({ length: 24 }, (_, i) => (
                <path
                  key={i}
                  d={`M-5 ${142 + i * 7} C 115 ${82 + i * 9}, 247 ${261 + i * 5}, 405 ${149 + i * 7} L 405 420 H -5Z`}
                  fill="var(--cover)"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
              ))}
            </g>
          )}
          <text x="22" y="376" fontSize="46" fill="currentColor" fontWeight="770" letterSpacing="-1.7">
            After hours
          </text>
          <rect width="400" height="400" filter="url(#grain)" opacity=".24" />
        </svg>
      </div>
      <div className="slip">
        <div>
          <AudioWaveform /> Playlist preview <ArrowUpRight />
        </div>
        <span>
          Buy U a Drank <b>T-Pain</b>
        </span>
        <span>
          Sweet Life <b>Frank Ocean</b>
        </span>
        <span>
          Lite Spots <b>KAYTRANADA</b>
        </span>
      </div>
    </>
  )
}

export function Front({ preview = false }: { preview?: boolean }) {
  const [version, choose] = useState(0)
  useEffect(() => {
    if (!preview) return
    const brand = new URLSearchParams(location.search).get('brand')
    choose(
      Math.max(
        0,
        brands.findIndex((item) => item.name.toLowerCase() === brand),
      ),
    )
  }, [preview])
  if (!preview)
    return (
      <>
        <MusicHome />
        <section className="front">
          <div className="frame">
            <div id="faq" className="questions">
              <h2>FAQ</h2>
              <div>
                {faq.map(([q, a]) => (
                  <details key={q}>
                    <summary>
                      {q}
                      <Plus size={20} />
                    </summary>
                    <p>{a}</p>
                  </details>
                ))}
              </div>
            </div>
          </div>
        </section>
      </>
    )
  const { name, icon: Mark, style } = brands[version]!
  return (
    <div className={'front ' + style}>
      {preview && (
        <div className="concept" role="group" aria-label="Brand preview">
          {brands.map((item, i) => (
            <a
              href={'?brand=' + item.name.toLowerCase()}
              key={item.style}
              aria-current={i === version ? 'page' : undefined}
            >
              {item.name}
            </a>
          ))}
        </div>
      )}
      <div className="frame">
        <div className="mast">
          <a href="/" className="wordmark">
            <Mark size={31} strokeWidth={2.4} />
            {name}
          </a>
          <a className="jump" href="#how">
            How it works
          </a>
          <a className="jump" href="#faq">
            FAQ
          </a>
          {import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ? (
            <a className="open" href={(import.meta.env.VITE_ACCOUNT_ORIGIN || '') + '/account'}>
              Account <ArrowUpRight size={17} />
            </a>
          ) : (
            <a className="open" href="/studio?demo=playlist">
              Open studio <ArrowUpRight size={17} />
            </a>
          )}
        </div>
        <div className="pitch">
          <div className="intro">
            <h1>
              Your playlists,
              <br />
              in sync<span>.</span>
            </h1>
            <p>Sync Spotify and Apple Music playlists. Check your library for duplicate recordings.</p>
            <div className="ctas">
              <a className="start" href={hasAccounts ? accountUrl('sync') : '/studio?new=1'}>
                Sync playlists <ArrowRight size={18} />
              </a>
              <a href="/studio?demo=playlist">
                Try the demo <ArrowUpRight size={17} />
              </a>
            </div>
          </div>
          <a href="/studio?demo=playlist" className="art" aria-label="Explore the After hours playlist demo">
            <div className="art-stage" aria-hidden>
              <Artwork style={style} />
            </div>
          </a>
        </div>
        <div className="platforms">
          <span>Search tracks on</span>
          <Service icon={siSpotify} label="Spotify" />
          <Service icon={siApplemusic} label="Apple Music" />
          <Service icon={siSoundcloud} label="SoundCloud" />
          <Service icon={siYoutubemusic} label="YouTube Music" />
        </div>
        <div id="how" className="explain">
          <div>
            <h2>How it works</h2>
            <ol>
              <li>
                <strong>Choose a playlist.</strong> Search by name or paste a link from a connected service.
              </li>
              <li>
                <strong>Preview the pair.</strong> Check which tracks could be added on each side.
              </li>
              <li>
                <strong>Start daily sync.</strong> Only verified recordings are added.
              </li>
            </ol>
          </div>
          <div className="comparison">
            <div className="micro">Spotify → Apple Music</div>
            <h3>Buy U a Drank</h3>
            <p>T-Pain</p>
            <div className="release-example">
              <Check size={20} /> Epiphany <span>In your library</span>
            </div>
            <div className="release-example">
              <Disc3 size={20} /> Bar Mitzvah Party Hits <span>Compilation</span>
            </div>
            <a href="/studio?demo=playlist">
              See this match <ArrowUpRight size={17} />
            </a>
          </div>
        </div>
        <div id="faq" className="questions">
          <h2>FAQ</h2>
          <div>
            {faq.map(([question, answer]) => (
              <details key={question}>
                <summary>
                  {question}
                  <Plus size={20} />
                </summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </div>
        <div className="closing">
          <b>{name}</b>
          <a href="/studio?demo=dj">
            Try a DJ set <ArrowUpRight size={16} />
          </a>
          <a href="https://github.com/ianwatts22/pressing">
            Source code <ArrowUpRight size={16} />
          </a>
          <a href="/studio?demo=playlist">
            Open studio <ArrowUpRight size={16} />
          </a>
        </div>
      </div>
    </div>
  )
}
