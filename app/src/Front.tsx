import { useEffect, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CirclePlay,
  Disc3,
  Plus,
  CassetteTape,
  AudioLines,
} from "lucide-react";
import {
  siSpotify,
  siApplemusic,
  siSoundcloud,
  siYoutubemusic,
  type SimpleIcon,
} from "simple-icons";

function Service({ icon, label }: { icon: SimpleIcon; label: string }) {
  return (
    <b className="service">
      <svg
        viewBox="0 0 24 24"
        role="img"
        aria-label={label}
        fill={"#" + icon.hex}
      >
        <path d={icon.path} />
      </svg>
      {label}
    </b>
  );
}

export const faq = [
  [
    "How do I share a DJ set tracklist?",
    "Paste one song per line, like “04:11 Solange - Losing You”, or choose a CSV, TSV, JSON or text export. Select Share, then copy the link. Friends can open it without an account and search for each song on their preferred service.",
  ],
  [
    "Can I sync Spotify and Apple Music playlists?",
    "You can compare playlist exports, review versions and download a JSON plan of proposed additions. Pass the Set doesn’t sign in to streaming accounts or write to your library. A sync link updates when you publish a revised tracklist.",
  ],
  [
    "How do you catch the wrong album or a duplicate?",
    "The studio checks recording codes, artist, title, album, duration and version details when available. It looks for an existing library copy and flags tracks already in the destination playlist. You can choose a different release or skip a song.",
  ],
  [
    "Can I paste a SoundCloud or YouTube mix URL?",
    "Start with the tracklist from the description. The studio accepts text and playlist exports. It can’t identify audio from a mix URL yet.",
  ],
  [
    "Who can see my playlist?",
    "Anyone with the complete link can read and copy the shared tracklist. Your library export and match choices stay in your browser. Links expire 30 days after creation. Revoke one sooner from Links on the browser you used to create it.",
  ],
] as const;

const brands = [
  {
    name: "Pass the Set",
    icon: Disc3,
    style: "record",
    line: "Share the set.",
    sub: "Keep the right versions.",
  },
  {
    name: "SameTape",
    icon: CassetteTape,
    style: "tape",
    line: "One tracklist.",
    sub: "Everyone’s music app.",
  },
  {
    name: "Mixspool",
    icon: AudioLines,
    style: "club",
    line: "Pass the set.",
    sub: "Keep the right mix.",
  },
] as const;

function Artwork({ style }: { style: string }) {
  if (style === "tape")
    return (
      <div className="tape-case">
        <div className="tape-paper">
          <b>A</b>
          <em>Sunset set</em>
          <div className="tape-window">
            <i />
            <span />
            <i />
          </div>
          <div className="tape-stamp">NORMAL BIAS　 /　 C–60　　STEREO</div>
        </div>
        <div className="tape-bottom">●　⁃　　 ⁃　●</div>
      </div>
    );
  return (
    <>
      <div className="vinyl">
        <div />
      </div>
      <div className="jacket">
        <svg viewBox="0 0 400 400" aria-hidden>
          <defs>
            <filter id="grain">
              <feTurbulence
                type="fractalNoise"
                baseFrequency=".75"
                numOctaves="3"
                stitchTiles="stitch"
              />
            </filter>
          </defs>
          <g
            fontWeight="700"
            fontFamily="monospace"
            fontSize="12"
            fill="currentColor"
          >
            <text x="20" y="31">
              SIDE A
            </text>
            <text x="379" y="31" textAnchor="end">
              STEREO
            </text>
          </g>
          {style === "club" ? (
            <g
              transform="translate(30 26) scale(.85)"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
            >
              {Array.from({ length: 36 }, (_, i) => (
                <ellipse
                  key={i}
                  cx="200"
                  cy="192"
                  rx="185"
                  ry="58"
                  transform={"rotate(" + i * 5 + " 200 192)"}
                />
              ))}
            </g>
          ) : (
            <g transform="translate(20 6) scale(.9) rotate(-32 200 200)">
              {Array.from({ length: 12 }, (_, i) => (
                <ellipse
                  key={i}
                  cx={123 + i * 14}
                  cy="197"
                  rx="89"
                  ry="141"
                  fill="var(--hot)"
                  stroke="currentColor"
                  strokeWidth="6"
                />
              ))}
              <ellipse cx="277" cy="197" rx="78" ry="130" fill="currentColor" />
              <ellipse cx="277" cy="197" rx="31" ry="52" fill="var(--hot)" />
              <ellipse cx="277" cy="197" rx="4" ry="6" fill="currentColor" />
            </g>
          )}
          <text
            x="16"
            y="381"
            fontSize="44"
            fill="currentColor"
            fontWeight="800"
            letterSpacing="-2.5"
          >
            Sunset set
          </text>
          <text
            x="379"
            y="379"
            fontFamily="monospace"
            fontWeight="700"
            fontSize="12"
            fill="currentColor"
            textAnchor="end"
          >
            VOL. 01
          </text>
          <rect width="400" height="400" filter="url(#grain)" opacity=".21" />
        </svg>
      </div>
      <div className="slip">
        <div>
          Tracklist <ArrowUpRight size={17} />
        </div>
        <span>
          <b>00:00</b> Air — All I Need
        </span>
        <span>
          <b>04:11</b> Solange — Losing You
        </span>
        <span>
          <b>08:20</b> Masego — Tadow
        </span>
      </div>
    </>
  );
}

export function Front({ preview = false }: { preview?: boolean }) {
  const [version, choose] = useState(0);
  useEffect(() => {
    if (!preview) return;
    const brand = new URLSearchParams(location.search).get("brand");
    choose(
      Math.max(
        0,
        brands.findIndex((item) => item.name.toLowerCase() === brand),
      ),
    );
  }, [preview]);
  const { name, icon: Mark, style, line, sub } = brands[version]!;
  return (
    <div className={"front " + style}>
      {preview && (
        <div className="concept" role="group" aria-label="Brand preview">
          {brands.map((item, i) => (
            <a
              href={"?brand=" + item.name.toLowerCase()}
              key={item.style}
              aria-current={i === version ? "page" : undefined}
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
          <a className="open" href="/studio">
            Open studio <ArrowUpRight size={17} />
          </a>
        </div>
        <div className="pitch">
          <div className="intro">
            <h1>
              {line}
              <br />
              {sub}
            </h1>
            <p>
              Share a DJ set or playlist in one link. Friends can find each
              track on their music app and check it against the version in their
              library.
            </p>
            <div className="ctas">
              <a className="start" href="/studio?new=1">
                Share a playlist <ArrowRight size={19} />
              </a>
              <a href="/studio?demo=dj">
                <CirclePlay size={21} /> Try a DJ set
              </a>
            </div>
          </div>
          <a
            href="/studio?demo=dj"
            className="art"
            aria-label="Explore the Sunset set demo"
          >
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
                <strong>Bring your tracklist.</strong> Paste titles and artists
                or upload an export. Keep timestamps so friends can find the
                song from minute 32.
              </li>
              <li>
                <strong>Send one link.</strong> Share a snapshot of the night,
                or publish revisions to a sync link that listeners can follow.
                No account needed.
              </li>
              <li>
                <strong>Check the release.</strong> Compare with a library
                export. Reuse the copy you own, review uncertain matches and
                download a plan.
              </li>
            </ol>
          </div>
          <div className="comparison">
            <div className="micro">
              Sample match　 /　 Spotify → Apple Music
            </div>
            <h3>Buy U a Drank</h3>
            <p>T-Pain</p>
            <div className="release-example">
              <Check size={20} /> Epiphany <span>In your library</span>
            </div>
            <div className="release-example">
              <Disc3 size={20} /> Bar Mitzvah Party Hits{" "}
              <span>Compilation</span>
            </div>
            <a href="/studio">
              Inspect this match <ArrowUpRight size={17} />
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
          <a href="https://github.com/ianwatts22/pressing">
            Source code <ArrowUpRight size={16} />
          </a>
          <a href="/studio">
            Open studio <ArrowUpRight size={16} />
          </a>
        </div>
      </div>
    </div>
  );
}
