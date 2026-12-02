// Prod-like testing, v1 (docs/prod-like-testing.md, "Scrubbing"): the masking rules the owner reviews, and the SQL that applies and
// checks them on the scrubbed parent every box branches from. Pure: no Worker imports, so the unit tests run it under node --test.
//
// A rule names one column and a strategy. Defaults come from the column's name and type and from counts sampled on the source (how
// many values look like an email or a phone number; never the values). The masked value is derived from a per-org salt and the
// original (md5), so it is stable across refreshes and across tables (joins on an email still match) but does not reveal the original.
// Fail closed: after the scrub every masked column must be all masked, and no kept text or JSON column may hold an email address.

export const STRATEGIES = ["keep", "email", "name", "phone", "address", "ip", "date", "hash", "redact", "null"] as const;
export type Strategy = (typeof STRATEGIES)[number];

/** What a strategy writes, for the settings page. */
export const STRATEGY_TEXT: Record<Strategy, string> = {
  keep: "Kept as is",
  email: "u<hash>@example.com",
  name: "Person <hash>",
  phone: "+1555<digits>",
  address: "<digits> Example Street",
  ip: "192.0.2.x",
  date: "Year only (Jan 1)",
  hash: "md5 of salt and value",
  redact: "[redacted], or {} for JSON",
  null: "NULL",
};

/** A column of the source, as introspection reports it. `type` is Postgres' format_type (e.g. "character varying(255)", "jsonb"). */
export type Column = {
  schema: string;
  table: string;
  column: string;
  type: string;
  nullable: boolean;
  /** Generated columns are recomputed from the others; they cannot be updated. */
  generated?: boolean;
  /** A materialized view's column: refreshed after the scrub, never updated. */
  view?: boolean;
  /** Sampled on the source: rows looked at, and how many values looked like an email or a phone number. */
  sampled?: number;
  /** Values that contain an email somewhere, and values that are nothing but one. */
  emailHits?: number;
  emailWhole?: number;
  phoneHits?: number;
};
export type Rule = { schema: string; table: string; column: string; strategy: Strategy };
/** A column with its rule, for review: `flagged` when it may hold personal data, `approved` when the owner's saved rules cover it. */
export type RuleView = Column & { strategy: Strategy; reason: string; flagged: boolean; approved: boolean };

export class ScrubError extends Error {}

export type Kind = "text" | "json" | "inet" | "date" | "number" | "array" | "other";
export function kindOf(type: string): Kind {
  const t = type.toLowerCase();
  if (t.endsWith("[]")) return "array";
  if (/^(text|character varying|varchar|character|char|citext|name|bpchar)\b/.test(t) || t === '"char"') return "text";
  if (t === "json" || t === "jsonb") return "json";
  if (t === "inet" || t === "cidr") return "inet";
  if (/^(date|timestamp)/.test(t)) return "date";
  if (/^(smallint|integer|bigint|numeric|decimal|real|double precision)/.test(t)) return "number";
  return "other";
}

const ALLOWED: Record<Kind, Strategy[]> = {
  text: STRATEGIES.filter((s) => s !== "date"),
  json: ["keep", "redact", "null"],
  array: ["keep", "redact", "null"],
  inet: ["keep", "ip", "null"],
  date: ["keep", "date", "null"],
  number: ["keep", "null"],
  other: ["keep", "null"],
};
export const allowedStrategies = (c: Pick<Column, "type" | "nullable" | "generated" | "view">): Strategy[] =>
  c.generated || c.view ? ["keep"] : ALLOWED[kindOf(c.type)].filter((s) => s !== "null" || c.nullable);

const key = (r: Pick<Rule, "schema" | "table" | "column">) => `${r.schema}\u0000${r.table}\u0000${r.column}`;

const PERSON_TABLE = /user|customer|person|people|member|contact|employee|account|profile|author|patient|client|lead|subscriber|guest|student|staff|applicant|owner|signup|invite/;
const BY_NAME: [RegExp, Strategy, string][] = [
  [/e-?mail/, "email", "an email address, by its name"],
  [/phone|mobile|msisdn|(^|_)tel$|telephone|(^|_)fax/, "phone", "a phone number, by its name"],
  [
    /^((first|last|middle|full|given|family|sur|display|legal|maiden|nick|contact|billing|shipping|customer|user|holder|card_?holder|account_?holder)_?name|firstname|lastname|surname|fullname)$/,
    "name",
    "a person's name, by its name",
  ],
  [/(^|_)ip(_?addr(ess)?)?$|remote_addr|client_ip|last_ip|ip_address/, "ip", "an IP address, by its name"],
  [/address|street|(^|_)addr|(^|_)zip|postal|postcode|(^|_)line_?[12]$/, "address", "an address, by its name"],
  [/birth|(^|_)dob$/, "date", "a date of birth, by its name"],
  [
    /passw|pwd|secret|token|api_?key|(^|_)otp|(^|_)salt$|(^|_)ssn$|social_sec|tax_?id|national_id|passport|card_?num|(^|_)pan$|(^|_)iban|account_?num|routing_?num|(^|_)cvv|(^|_)cvc|license_?num|private_key|session_id|(^|_)hash$|_digest$/,
    "hash",
    "a secret or an identifier, by its name",
  ],
  [/(^|_)notes?$|comment|message|(^|_)body$|(^|_)bio$|(^|_)about$|remarks|feedback|transcript|(^|_)chat/, "redact", "free text people write, by its name"],
];
const FREE_JSON = /meta|payload|data|details|raw|extra|attributes|properties|context|params|profile|settings|info/;

/** The default rule for a column, and why. */
export function infer(c: Column): { strategy: Strategy; reason: string; flagged: boolean } {
  const allowed = allowedStrategies(c);
  const pick = (s: Strategy, reason: string) => {
    if (allowed.includes(s)) return { strategy: s, reason, flagged: true };
    // A strategy the type cannot take (a phone number stored as bigint): blank it when it may be null, else flag it for review.
    if (allowed.includes("null")) return { strategy: "null" as Strategy, reason: `${reason}; NULL because the type is ${c.type}`, flagged: true };
    return { strategy: "keep" as Strategy, reason: `${reason}; review: ${c.type}${c.nullable ? "" : " not null"} takes no mask`, flagged: true };
  };
  if (c.generated) return { strategy: "keep", reason: "generated from other columns", flagged: false };
  if (c.view) return { strategy: "keep", reason: "materialized view: refreshed after the scrub", flagged: false };
  const name = c.column.toLowerCase();
  const kind = kindOf(c.type);
  const sampled = c.sampled ?? 0;
  // Whole values that are emails get a fake email; free text that only contains them is redacted (below, by name or by sample).
  const whole = c.emailWhole ?? c.emailHits ?? 0;
  if (kind === "text" && sampled && whole > sampled / 2) return pick("email", `${whole} of ${sampled} sampled values are email addresses`);
  for (const [re, s, why] of BY_NAME) if (re.test(name)) return pick(s, why);
  if (name === "name" && PERSON_TABLE.test(c.table.toLowerCase())) return pick("name", "a person's name (the name of a people table)");
  if (kind === "inet") return pick("ip", "an IP address, by its type");
  if (kind === "text" && sampled && (c.phoneHits ?? 0) > sampled / 2) return pick("phone", `${c.phoneHits} of ${sampled} sampled values look like phone numbers`);
  if ((kind === "text" || kind === "json" || kind === "array") && (c.emailHits ?? 0) > 0) return pick("redact", `${c.emailHits} of ${sampled} sampled values contain an email address`);
  if (kind === "json" && FREE_JSON.test(name)) return { strategy: "keep", reason: "free-form JSON: review it (the check after the scrub looks for email addresses)", flagged: true };
  return { strategy: "keep", reason: "", flagged: false };
}

/** The rules for review: the owner's saved rule where there is one, else the default. */
export function draftRules(columns: Column[], saved: Rule[] = []): RuleView[] {
  const by = new Map(saved.map((r) => [key(r), r]));
  return columns.map((c) => {
    const d = infer(c);
    const s = by.get(key(c));
    if (s && allowedStrategies(c).includes(s.strategy)) return { ...c, ...d, strategy: s.strategy, approved: true };
    return { ...c, ...d, approved: false };
  });
}

/** The owner's rules, checked against the columns they were drafted for. Throws ScrubError with the first problem. */
export function checkRules(columns: Column[], input: unknown): Rule[] {
  if (!Array.isArray(input)) throw new ScrubError("rules must be a list of {schema, table, column, strategy}");
  const cols = new Map(columns.map((c) => [key(c), c]));
  const out = new Map<string, Rule>();
  for (const r of input as Record<string, unknown>[]) {
    const k = r && typeof r === "object" ? key(r as Rule) : "";
    const c = cols.get(k);
    if (!c) throw new ScrubError(`no column ${String(r?.schema)}.${String(r?.table)}.${String(r?.column)} in the last scan: scan again`);
    if (!STRATEGIES.includes(r.strategy as Strategy)) throw new ScrubError(`${c.table}.${c.column}: strategy must be one of ${STRATEGIES.join(", ")}`);
    if (!allowedStrategies(c).includes(r.strategy as Strategy))
      throw new ScrubError(`${c.table}.${c.column} (${c.type}${c.nullable ? "" : ", not null"}) cannot take ${String(r.strategy)}; it can take ${allowedStrategies(c).join(", ")}`);
    out.set(k, { schema: c.schema, table: c.table, column: c.column, strategy: r.strategy as Strategy });
  }
  // Every column needs a decision: one left out keeps its default, which is what the owner saw.
  for (const c of columns) if (!out.has(key(c))) out.set(key(c), { schema: c.schema, table: c.table, column: c.column, strategy: infer(c).strategy });
  return [...out.values()];
}

/**
 * What a build applies: the saved rules over the columns found now. A column the saved rules do not know (new since the last review)
 * gets its default, so a new column that looks personal is masked from its first build; `added` lists those for the owner to review.
 */
export function rulesForBuild(columns: Column[], saved: Rule[]): { rules: Map<string, Strategy>; effective: Rule[]; added: RuleView[] } {
  const by = new Map(saved.map((r) => [key(r), r.strategy]));
  const rules = new Map<string, Strategy>();
  const added: RuleView[] = [];
  for (const c of columns) {
    const s = by.get(key(c));
    if (s && allowedStrategies(c).includes(s)) rules.set(key(c), s);
    else {
      const d = infer(c);
      if (d.flagged) added.push({ ...c, ...d, approved: false });
      rules.set(key(c), d.strategy);
    }
  }
  const effective = columns.map((c) => ({ schema: c.schema, table: c.table, column: c.column, strategy: rules.get(key(c))! }));
  return { rules, effective, added };
}

// ---------------------------------------------------------------- SQL

export const qi = (s: string) => `"${s.replaceAll('"', '""')}"`;
export const ql = (s: string) => `'${s.replaceAll("'", "''")}'`;
export const qt = (c: Pick<Column, "schema" | "table">) => `${qi(c.schema)}.${qi(c.table)}`;

/** An email anywhere in a value (case-insensitive, ~*). */
export const EMAIL_RE = "[a-z0-9._%+-]+@[a-z0-9-]+(\\.[a-z0-9-]+)*\\.[a-z]{2,}";
/** An email outside the domains reserved for examples (RFC 2606), which is what the masks write. */
export const REAL_EMAIL_RE = "[a-z0-9._%+-]+@(?!example\\.(com|org|net)([^a-z0-9.-]|$))[a-z0-9-]+(\\.[a-z0-9-]+)*\\.[a-z]{2,}";
/** A whole value that looks like a phone number. */
export const PHONE_RE = "^\\+?[0-9][0-9 ().-]{7,}[0-9]$";

/** The masked value of a column under a strategy, cast back to its type (a varchar(n) is cut to n). Null stays null. */
export function maskExpr(c: Column, strategy: Strategy, salt: string): string {
  const ref = qi(c.column);
  const h = `md5(${ql(salt)} || ${ref}::text)`;
  const kind = kindOf(c.type);
  let e: string;
  switch (strategy) {
    case "keep":
      return ref;
    case "null":
      return "null";
    case "email":
      e = `'u' || left(${h}, 12) || '@example.com'`;
      break;
    case "name":
      e = `'Person ' || left(${h}, 8)`;
      break;
    case "phone":
      e = `'+1555' || left(translate(${h}, 'abcdef', '012345'), 7)`;
      break;
    case "address":
      e = `left(translate(${h}, 'abcdef', '123456'), 4) || ' Example Street'`;
      break;
    case "ip":
      e = `'192.0.2.' || get_byte(decode(left(${h}, 2), 'hex'), 0)::text`;
      break;
    case "date":
      e = `date_trunc('year', ${ref})`;
      break;
    case "hash":
      e = h;
      break;
    case "redact":
      e = kind === "json" ? "'{}'" : kind === "array" ? "'{}'" : "'[redacted]'";
      break;
  }
  return `case when ${ref} is null then null else (${e})::${c.type} end`;
}

/** A regex for a literal, or any prefix of it: `ab` gives (a(b)?)?. A varchar(n) cuts a mask short; the check still knows it. */
const prefixes = (lit: string) => [...lit].reduceRight((inner, ch) => `(${ch.replace(/[.+*?^$()[\]{}|\\]/g, (m) => "\\" + m)}${inner})?`, "");

/** True for a value its mask wrote (per row, on non-null values): the check that every row of a masked column was masked. */
export function maskedCheck(c: Column, strategy: Strategy): string | null {
  const v = `${qi(c.column)}::text`;
  const re = (r: string) => `${v} ~ '^${r}$'`;
  switch (strategy) {
    case "keep":
      return null;
    case "null":
      return "false";
    case "email":
      return re(`u[0-9a-f]{0,12}${prefixes("@example.com")}`);
    case "name":
      return re(`P${prefixes("erson ")}[0-9a-f]{0,8}`);
    case "phone":
      return re(`\\+${prefixes("1555")}[0-9]{0,7}`);
    case "address":
      return re(`[0-9]{1,4}${prefixes(" Example Street")}`);
    case "ip":
      return re("192\\.0\\.2\\.[0-9]{1,3}(/32)?");
    case "date":
      return `date_trunc('year', ${qi(c.column)}) = ${qi(c.column)}`;
    case "hash":
      return re("[0-9a-f]{1,32}");
    case "redact":
      return kindOf(c.type) === "text" ? re(`\\[${prefixes("redacted]")}`) : `${v} in ('{}', '[]')`;
  }
}

/** Groups columns by table, in a stable order. */
export function byTable(columns: Column[]): Column[][] {
  const m = new Map<string, Column[]>();
  for (const c of columns) {
    const k = `${c.schema}\u0000${c.table}`;
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(c);
  }
  return [...m.values()];
}

/** The in-place scrub of one table (a Neon branch of the source): one UPDATE of every masked column, or null when nothing is masked. */
export function updateSql(cols: Column[], rules: Map<string, Strategy>, salt: string): string | null {
  const sets = cols.filter((c) => !c.generated && !c.view && (rules.get(key(c)) ?? "keep") !== "keep").map((c) => `${qi(c.column)} = ${maskExpr(c, rules.get(key(c))!, salt)}`);
  return sets.length ? `update ${qt(cols[0])} set ${sets.join(", ")}` : null;
}

/** The copy of one table with the masks applied inside the SELECT (a URL source through postgres_fdw), so PII never lands. */
export function copySql(cols: Column[], from: string, rules: Map<string, Strategy>, salt: string): string {
  const own = cols.filter((c) => !c.generated);
  return `insert into ${qt(cols[0])} (${own.map((c) => qi(c.column)).join(", ")}) select ${own.map((c) => maskExpr(c, rules.get(key(c)) ?? "keep", salt)).join(", ")} from ${from}`;
}

/**
 * The check after the scrub, for one table: rows whose masked column holds a value its mask did not write (all rows), and kept text,
 * JSON and array values holding an email outside the example domains (the first `sample` rows). One row of counts; null when the
 * table has nothing to check.
 */
export function verifySql(cols: Column[], rules: Map<string, Strategy>, sample = 20_000): { sql: string; checks: { column: string; what: "unmasked" | "email" }[] } | null {
  const checks: { column: string; what: "unmasked" | "email" }[] = [];
  const full: string[] = [];
  const sampled: string[] = [];
  cols.forEach((c, i) => {
    const s = rules.get(key(c)) ?? "keep";
    const m = maskedCheck(c, s);
    if (m) {
      full.push(`count(*) filter (where ${qi(c.column)} is not null and not (${m}))::int as u${i}`);
      checks.push({ column: c.column, what: "unmasked" });
    } else if (["text", "json", "array"].includes(kindOf(c.type))) {
      sampled.push(`count(*) filter (where ${qi(c.column)}::text ~* '${REAL_EMAIL_RE}')::int as e${i}`);
      checks.push({ column: c.column, what: "email" });
    }
  });
  if (!checks.length) return null;
  const parts: string[] = [];
  if (full.length) parts.push(`(select row_to_json(f) from (select ${full.join(", ")} from ${qt(cols[0])}) f) as full`);
  if (sampled.length) {
    const used = cols.filter((c) => !maskedCheck(c, rules.get(key(c)) ?? "keep") && ["text", "json", "array"].includes(kindOf(c.type)));
    parts.push(`(select row_to_json(s) from (select ${sampled.join(", ")} from (select ${used.map((c) => qi(c.column)).join(", ")} from ${qt(cols[0])} limit ${sample}) t) s) as sampled`);
  }
  return { sql: `select ${parts.join(", ")}`, checks };
}

/** Reads verifySql's row back into the problems it found, in words. */
export function verifyProblems(cols: Column[], row: { full?: Record<string, number> | null; sampled?: Record<string, number> | null }): string[] {
  const out: string[] = [];
  cols.forEach((c, i) => {
    const u = row.full?.[`u${i}`];
    const e = row.sampled?.[`e${i}`];
    if (u) out.push(`${c.schema}.${c.table}.${c.column}: ${u} value(s) not masked`);
    if (e) out.push(`${c.schema}.${c.table}.${c.column}: ${e} sampled value(s) contain an email address; mask the column`);
  });
  return out;
}

/** Introspection of a database (the source, a Neon branch): user tables, partitioned parents and materialized views, not extensions'. */
export const INTROSPECT_SQL = `select n.nspname as schema, c.relname as "table", c.relkind::text as relkind, a.attname as "column",
  format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable, a.attgenerated::text <> '' as generated, c.reltuples::bigint as rows
from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
where a.attnum > 0 and not a.attisdropped and c.relkind in ('r', 'p', 'm') and not c.relispartition
  and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') and n.nspname !~ '^(pg_|dorks_)'
  and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
order by 1, 2, a.attnum`;

export type IntrospectRow = { schema: string; table: string; relkind: string; column: string; type: string; nullable: boolean; generated: boolean; rows: number | string };
export const columnsOf = (rows: IntrospectRow[]): Column[] =>
  rows.map((r) => ({
    schema: r.schema,
    table: r.table,
    column: r.column,
    type: r.type,
    nullable: !!r.nullable,
    ...(r.generated ? { generated: true } : {}),
    ...(r.relkind === "m" ? { view: true } : {}),
  }));

/** Counts on a sample of one table's rows (never the values): how many look like an email or a phone number, per text column. */
export function sampleSql(cols: Column[], from: string, limit = 500): string | null {
  const text = cols.map((c, i) => ({ c, i })).filter(({ c }) => ["text", "json", "array"].includes(kindOf(c.type)));
  if (!text.length) return null;
  const counts = text.flatMap(({ c, i }) => [
    `count(*) filter (where ${qi(c.column)}::text ~* '${EMAIL_RE}')::int as e${i}`,
    `count(*) filter (where ${qi(c.column)}::text ~* '^${EMAIL_RE}$')::int as w${i}`,
    `count(*) filter (where ${qi(c.column)}::text ~ '${PHONE_RE}')::int as p${i}`,
  ]);
  return `select count(*)::int as n, ${counts.join(", ")} from (select ${text.map(({ c }) => qi(c.column)).join(", ")} from ${from} limit ${limit}) t`;
}
export function applySample(cols: Column[], row: Record<string, number>) {
  cols.forEach((c, i) => {
    if (row[`e${i}`] === undefined) return;
    c.sampled = row.n;
    c.emailHits = row[`e${i}`];
    c.emailWhole = row[`w${i}`];
    c.phoneHits = row[`p${i}`];
  });
}
