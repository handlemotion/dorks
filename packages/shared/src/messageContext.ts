import { z } from "zod";

/**
 * What the sender's device says about when and where they are, sent beside a chat message (POST /dorks/:id/messages `context`) and
 * carried on its user_message command (packages/shared bridge.ts). The agent reads it as one `<dorks-context>` line after the message
 * (`withContext`); the transcript never shows it. The web sends its time zone and locale; the iPhone app adds a coarse location when
 * the owner turned on Share Location (apps/mobile lib/location.ts).
 */

/** An IANA zone ("UTC", "Europe/Berlin", "America/Argentina/Buenos_Aires", "Etc/GMT+5") that this runtime's Intl knows. */
const timeZone = z
  .string()
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,3}$/)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  });
/** A BCP 47 language tag ("en-US", "pt-BR", "zh-Hant-TW"). */
const locale = z
  .string()
  .max(64)
  .regex(/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,8}$/);
/** A place name from the device's reverse geocoder; never anything that could close the line it is written into. */
const place = z
  .string()
  .transform((s) => s.replace(/[<>\r\n\t]+/g, " ").trim())
  .pipe(z.string().min(1).max(80));

export const messageLocation = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  /** Radius of uncertainty of the fix, in metres. */
  accuracy: z.number().nonnegative().max(1_000_000).optional(),
  city: place.optional(),
  region: place.optional(),
  /** ISO 3166 code when the geocoder gives one, else the country's name. */
  country: place.optional(),
  /** When the device took the fix, ms since the epoch. */
  at: z.number().int().nonnegative(),
});
export type MessageLocation = z.infer<typeof messageLocation>;

export const messageContext = z.object({
  timeZone: timeZone.optional(),
  locale: locale.optional(),
  /** Only when the owner shares it (the iPhone app's Share Location). */
  location: messageLocation.optional(),
});
export type MessageContext = z.infer<typeof messageContext>;

/** Coordinates are kept to two decimals (about a kilometre), whatever the device sent; so is the accuracy claimed for them. */
const COARSE = 100;
const MIN_ACCURACY_M = 1_000;

/**
 * The context a message carries, made safe to store and show: each field is checked on its own, so one the server does not know (a
 * time zone newer than its Intl, a malformed locale) drops alone instead of refusing the message; coordinates are rounded. undefined
 * when nothing is left.
 */
export function parseMessageContext(raw: unknown): MessageContext | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const tz = timeZone.safeParse(r.timeZone);
  const lang = locale.safeParse(r.locale);
  const loc = messageLocation.safeParse(r.location);
  const out: MessageContext = {
    ...(tz.success ? { timeZone: tz.data } : {}),
    ...(lang.success ? { locale: lang.data } : {}),
    ...(loc.success ? { location: coarse(loc.data) } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

const round = (n: number) => Math.round(n * COARSE) / COARSE;
const coarse = (l: MessageLocation): MessageLocation => ({
  ...l,
  lat: round(l.lat),
  lon: round(l.lon),
  accuracy: Math.max(MIN_ACCURACY_M, Math.round((l.accuracy ?? 0) / 100) * 100),
});

function localTime(tz: string, now: number): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "shortOffset",
    }).format(now);
  } catch {
    return null;
  }
}

function age(ms: number): string {
  const min = Math.round(Math.max(0, ms) / 60_000);
  if (min < 2) return "just now";
  if (min < 90) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/**
 * The one line the agent reads after the user's message: their local time (from `now`, when it is written to the agent), locale and
 * coarse location. "" with nothing to say. For example:
 * `<dorks-context>local time: Thu, Dec 10, 2026, 19:04 GMT+1 (Europe/Berlin); locale: de-DE; location: about Berlin, Berlin, DE
 * (52.52, 13.4, ±1 km, just now)</dorks-context>`
 */
export function contextLine(ctx: MessageContext | undefined, now = Date.now()): string {
  if (!ctx) return "";
  const parts: string[] = [];
  const time = ctx.timeZone && localTime(ctx.timeZone, now);
  if (time) parts.push(`local time: ${time} (${ctx.timeZone})`);
  if (ctx.locale) parts.push(`locale: ${ctx.locale}`);
  const l = ctx.location;
  if (l) {
    const where = [l.city, l.region, l.country].filter(Boolean).join(", ");
    const km = Math.max(1, Math.round((l.accuracy ?? MIN_ACCURACY_M) / 1000));
    parts.push(`location: ${where ? `about ${where} ` : ""}(${l.lat}, ${l.lon}, ±${km} km, ${age(now - l.at)})`);
  } else parts.push("location: not shared");
  return `<dorks-context>${parts.join("; ")}</dorks-context>`;
}

/** The user's message as the agent reads it: the text, then its context line when there is one. */
export const withContext = (text: string, ctx: MessageContext | undefined, now = Date.now()): string => {
  const line = contextLine(ctx, now);
  return line ? `${text}\n\n${line}` : text;
};

/** The standing line on reading it, in both runtimes' instructions (infra/bridge guidance.ts, apps/cloud brainPrompt.ts). */
export const MESSAGE_CONTEXT_GUIDANCE = [
  "A user's message can end with a <dorks-context> line their app adds: their local time and time zone, their locale and, when they",
  "share it, their approximate location (to about a kilometre). They did not type it: use it quietly for whatever depends on when or",
  'where they are ("near me", "tonight", opening hours, local dates and units) and do not repeat it back. When a question needs their',
  "location and the line says it is not shared, ask where they are (in the iPhone app they can turn on Share Location in Settings).",
].join(" ");
