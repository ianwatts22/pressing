"use node";
import {
  createPrivateKey,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  createDecipheriv,
  createCipheriv,
  randomBytes,
  createHash,
} from "node:crypto";
import { v } from "convex/values";
import { z } from "zod";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { signDeveloperToken } from "./musicKit";
import { sharedTracks, enrichSharedTracks } from "../engine/readers";
import { checkAdditions, spotifySnapshot } from "../engine/spotifySync";
import { matchNewTracks } from "../engine/sync";
import { onOperation, retryDelay, writeResult } from "../engine/operations";
import { identity } from "../engine/matcher";
import type { Track } from "../engine/types";

const digest = (input: string) =>
  createHash("sha256").update(input).digest("hex");
const ids = (rows: Track[]) => rows.map((t) => digest(t.id));
const credentials = z.object({
  client: z.string().min(1).max(128),
  refresh: z.string().min(1).max(8192),
});
type Grant = z.infer<typeof credentials>;
function key() {
  return createPrivateKey({
    key: Buffer.from(process.env.DIAL_ENCRYPTION_KEY ?? "", "base64"),
    type: "pkcs8",
    format: "der",
  });
}
function seal(grant: Grant) {
  const secret = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify(grant)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const wrap = publicEncrypt(
    { key: createPublicKey(key()), oaepHash: "sha256" },
    secret,
  );
  return [wrap, iv, body].map((b) => b.toString("base64")).join(".");
}
function open(box: string) {
  const [wrap, iv, body] = box
    .split(".")
    .map((part) => Buffer.from(part, "base64"));
  if (!wrap || !iv || !body) throw Error("Invalid connection");
  const secret = privateDecrypt({ key: key(), oaepHash: "sha256" }, wrap);
  const decipher = createDecipheriv("aes-256-gcm", secret, iv);
  decipher.setAuthTag(body.subarray(-16));
  return credentials.parse(
    JSON.parse(
      Buffer.concat([
        decipher.update(body.subarray(0, -16)),
        decipher.final(),
      ]).toString(),
    ),
  );
}
export const publicKey = internalAction({
  args: {},
  returns: v.string(),
  handler: async () =>
    createPublicKey(key())
      .export({ format: "der", type: "spki" })
      .toString("base64"),
});

class Reconnect extends Error {}
class Limited extends Error {
  constructor(readonly delay: number) {
    super("Throttled");
  }
}
async function refresh(box: string, signal: AbortSignal) {
  const grant = open(box);
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: grant.refresh,
      client_id: grant.client,
    }),
  });
  if (res.status === 429) throw new Limited(retryDelay(res, 60000));
  if (res.status >= 500) throw Error("Spotify unavailable");
  if (!res.ok) throw new Reconnect();
  const data = await res.json();
  if (
    typeof data.access_token !== "string" ||
    !data.access_token ||
    (data.scope && !data.scope.split(" ").includes("playlist-modify-public"))
  )
    throw new Reconnect();
  return {
    token: data.access_token as string,
    grant: data.refresh_token
      ? seal(credentials.parse({ ...grant, refresh: data.refresh_token }))
      : box,
  };
}

export const enroll = internalAction({
  args: {
    source: v.string(),
    market: v.string(),
    target: v.string(),
    fingerprint: v.string(),
    grant: v.string(),
  },
  returns: v.string(),
  handler: async (
    ctx,
    { source, market, target, fingerprint, grant },
  ): Promise<string> => {
    if (!/^[a-zA-Z0-9]{22}$/.test(target) || grant.length > 20000)
      return "invalid";
    const signal = AbortSignal.timeout(90000);
    try {
      const tracks = await sharedTracks(
        signDeveloperToken(false),
        market,
        source,
        signal,
      );
      if (
        !tracks.length ||
        digest(JSON.stringify(tracks.map((t) => t.id))) !== fingerprint
      )
        return "different";
      const spotify = await refresh(grant, signal);
      const destination = await spotifySnapshot(
        spotify.token,
        signal,
        "dial",
        target,
      );
      if (
        !destination.ownerId ||
        destination.id !== target ||
        destination.skipped
      )
        return "invalid";
      const saved = await ctx.runMutation(internal.daily.connect, {
        source,
        market,
        target,
        owner: destination.ownerId,
        grant: spotify.grant,
        seen: ids(tracks),
      });
      return saved ? "connected" : "conflict";
    } catch (e) {
      return e instanceof Reconnect
        ? "reconnect"
        : e instanceof Limited
          ? "cooldown"
          : "unavailable";
    }
  },
});

export const run = internalAction({
  args: { id: v.id("dailySync"), generation: v.number() },
  returns: v.null(),
  handler: async (ctx, ticket): Promise<null> => {
    const loaded: Doc<"dailySync"> | null = await ctx.runQuery(
      internal.daily.load,
      ticket,
    );
    if (!loaded) return null;
    const row = loaded;
    const signal = AbortSignal.timeout(240000);
    let outcome = "failed",
      retryAt = 0,
      added = 0,
      held = 0,
      seen: string[] | undefined;
    let denied = false;
    const stop = onOperation(({ outcome, delay, retry }) => {
      if (
        !retry &&
        ["rate_limit", "quota", "server"].includes(outcome) &&
        delay
      )
        retryAt = Math.max(retryAt, Date.now() + delay);
      if (!retry && outcome === "denied") denied = true;
    });
    const checkpoint = async (change: {
      grant?: string;
      pending?: boolean;
    }) => {
      if (
        !(await ctx.runMutation(internal.daily.checkpoint, {
          ...ticket,
          ...change,
        }))
      )
        throw Error("Inactive");
    };
    async function execute() {
      const dev = signDeveloperToken(false);
      const source = () => sharedTracks(dev, row.market, row.source, signal);
      const tracks = await source();
      if (!tracks.length) return "changed";
      const previous = new Set(row.seen);
      const next = ids(tracks);
      const fresh = tracks.filter((_, i) => !previous.has(next[i]!));
      if (!fresh.length) {
        seen = next;
        return "unchanged";
      }
      if (fresh.length > 25) return "changed";
      const before = JSON.stringify(tracks.map(identity));
      await enrichSharedTracks(fresh, dev, row.market, signal);
      const spotify = await refresh(row.grant, signal);
      if (spotify.grant !== row.grant)
        await checkpoint({ grant: spotify.grant });
      const destination = async () => {
        const snapshot = await spotifySnapshot(
          spotify.token,
          signal,
          "dial",
          row.target,
        );
        if (
          snapshot.ownerId !== row.owner ||
          snapshot.id !== row.target ||
          snapshot.skipped
        )
          throw Error("Changed");
        return snapshot;
      };
      const original = await destination();
      const changes = await matchNewTracks(
        fresh,
        original,
        spotify.token,
        signal,
      );
      const picks = changes.flatMap((c) => (c.pick ? [c.pick] : []));
      held = changes.filter((c) => c.status === "review").length;
      if (picks.length) {
        checkAdditions(original.tracks, picks);
        const [apple, current] = await Promise.all([source(), destination()]);
        if (
          JSON.stringify(apple.map(identity)) !== before ||
          JSON.stringify(original.tracks.map(identity)) !==
            JSON.stringify(current.tracks.map(identity))
        )
          return "changed";
        await checkpoint({ pending: true });
        const response = await fetch(
          "https://api.spotify.com/v1/playlists/" + row.target + "/items",
          {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
            headers: {
              Authorization: "Bearer " + spotify.token,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              uris: picks.map((t) => "spotify:track:" + t.id),
            }),
          },
        );
        writeResult("Spotify", response);
        if (!response.ok) {
          if ([401, 403, 429].includes(response.status))
            await checkpoint({ pending: false });
          throw Error("Append declined");
        }
        const expected = [...original.tracks, ...picks].map((t) => t.id);
        const verify = async () =>
          JSON.stringify((await destination()).tracks.map((t) => t.id)) ===
          JSON.stringify(expected);
        if (!(await verify())) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (!(await verify())) throw Error("Unconfirmed");
        }
        await checkpoint({ pending: false });
        added = picks.length;
      }
      seen = next;
      return "verified";
    }
    try {
      outcome = await execute();
    } catch (error) {
      if (error instanceof Limited)
        retryAt = Math.max(retryAt, Date.now() + error.delay);
      outcome =
        retryAt > Date.now()
          ? "cooldown"
          : denied || error instanceof Reconnect
            ? "reconnect"
            : "failed";
    } finally {
      stop();
    }
    await ctx.runMutation(internal.daily.finish, {
      ...ticket,
      ...(seen ? { seen } : {}),
      added,
      held,
      retryAt,
      outcome,
    });
    return null;
  },
});
