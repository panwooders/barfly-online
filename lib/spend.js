// Contatore globale della spesa IA, salvato su Supabase (riga "spend" di vocab_kv).
// Ogni funzione che chiama Anthropic ci aggiunge il costo stimato dai token:
// vale per tutti i dispositivi e non si azzera mai da solo.
//
// Forma: { usd, calls, since, kinds: { generate:{usd,calls}, context:{...}, distractors:{...} } }

// Prezzi in dollari per milione di token. Haiku 5.5 ha due fasce secondo la lunghezza del prompt.
export const PRICES = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5, longIn: 0.5, longOut: 2.5, longAt: 100000 },
  "claude-haiku-4-5": { in: 1, out: 5 },
  "claude-sonnet-4-6": { in: 3, out: 15 },
};

export function priceFor(model) {
  const key = Object.keys(PRICES).find((k) => model === k || model.startsWith(k + "-"));
  return key ? PRICES[key] : null;
}

// Costo in dollari dei token di UNA richiesta (la fascia di prezzo dipende dalla sua lunghezza).
export function tokenCost(usage, p) {
  if (!usage || !p) return 0;
  const inTok = usage.input_tokens || 0;
  const cacheRead = usage.cache_read_input_tokens || 0;
  const cacheWrite = usage.cache_creation_input_tokens || 0;
  const out = usage.output_tokens || 0;
  const long = p.longAt && inTok + cacheRead + cacheWrite > p.longAt;
  const pin = long ? p.longIn : p.in;
  const pout = long ? p.longOut : p.out;
  return (inTok * pin + cacheRead * pin * 0.1 + cacheWrite * pin * 1.25 + out * pout) / 1e6;
}

export function emptyLedger() {
  return { usd: 0, calls: 0, since: new Date().toISOString(), kinds: {} };
}

function supa() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return {
    base: url.replace(/\/$/, "") + "/rest/v1/vocab_kv",
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
  };
}

// null se la riga non esiste ancora.
export async function readLedger() {
  const s = supa();
  if (!s) throw new Error("Supabase non configurato sul server.");
  const res = await fetch(s.base + "?key=eq.spend&select=value", { headers: s.headers });
  if (!res.ok) throw new Error("Supabase: " + (await res.text()));
  const rows = await res.json();
  const v = rows[0] && rows[0].value;
  return v && typeof v.usd === "number" ? v : null;
}

export async function writeLedger(ledger) {
  const s = supa();
  if (!s) throw new Error("Supabase non configurato sul server.");
  const res = await fetch(s.base + "?on_conflict=key", {
    method: "POST",
    headers: { ...s.headers, Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify([{ key: "spend", value: ledger, updated_at: new Date().toISOString() }]),
  });
  if (!res.ok) throw new Error("Supabase: " + (await res.text()));
}

// Aggiunge una chiamata al contatore. Non fa mai fallire la richiesta che la chiama:
// in caso di problemi restituisce null.
export async function recordSpend(kind, usd) {
  try {
    const l = (await readLedger()) || emptyLedger();
    const add = typeof usd === "number" && isFinite(usd) ? usd : 0;
    const k = l.kinds[kind] || { usd: 0, calls: 0 };
    l.kinds = { ...l.kinds, [kind]: { usd: k.usd + add, calls: k.calls + 1 } };
    l.usd += add;
    l.calls += 1;
    await writeLedger(l);
    return l;
  } catch (e) {
    console.error("spend: registrazione non riuscita", kind, e.message || e);
    return null;
  }
}
