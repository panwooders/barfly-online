import { priceFor, tokenCost, recordSpend } from "../lib/spend.js";

// Distrattori per il quiz, generati in blocco per le schede che non li hanno
// (quelle nate prima che la generazione della scheda li includesse).
// Riceve { items: [{ id, term, type, meaning_it }] } (max 20), restituisce
// { results: [{ id, meaning_short, distractors_it: [3], distractors_en: [3] }] }.
// Le schede nuove li ricevono gia in /api/generate: questa serve una volta sola.
const SYSTEM_PROMPT = `Sei un tutor d'inglese per uno studente italiano e prepari distrattori per un quiz a risposta multipla. Per ogni termine ricevuto restituisci il significato breve, 3 distrattori in italiano e 3 in inglese.

- "meaning_short": il significato corretto del termine in italiano, condensato in 2-6 parole (es. "sbrigarsi, affrettarsi"), senza spiegazioni d'uso. E la risposta giusta del quiz.
- "distractors_it": 3 significati in italiano PLAUSIBILI MA SBAGLIATI per il termine, vicini per tema o registro cosi da essere insidiosi, ma chiaramente NON corretti e mai sinonimi del significato giusto. Stessa forma, stessa struttura e STESSA LUNGHEZZA di "meaning_short" (2-6 parole): nessuna opzione deve distinguersi per lunghezza o dettaglio.
- "distractors_en": 3 termini/espressioni inglesi PLAUSIBILI MA SBAGLIATI, dello stesso tipo e di lunghezza simile al termine giusto (una parola contro parole singole, un'espressione contro espressioni), simili per forma, suono o significato, tipiche confusioni. Mai sinonimi corretti: dato il significato italiano, solo il termine giusto deve essere la risposta. Non mettere "to" davanti ai verbi.

Restituisci SOLO JSON, senza testo prima o dopo, senza backtick: {"results":[{"id":string (lo stesso ricevuto),"meaning_short":string,"distractors_it":[string,string,string],"distractors_en":[string,string,string]}]}, un elemento per ogni termine ricevuto.`;

const DEFAULT_MODEL = "claude-haiku-4-5";
const MAX_ITEMS = 20;

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const str = (v) => (typeof v === "string" ? v.trim() : "");
const triple = (arr) =>
  Array.isArray(arr) ? arr.map(str).filter(Boolean).slice(0, 3) : [];

export default {
  async fetch(request) {
    if (request.method !== "POST") {
      return json({ error: "Metodo non consentito." }, 405);
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json({ error: "Corpo della richiesta non valido." }, 400);
    }

    const items = (Array.isArray(body && body.items) ? body.items : [])
      .map((x) => ({ id: str(x && x.id), term: str(x && x.term), type: str(x && x.type), meaning_it: str(x && x.meaning_it) }))
      .filter((x) => x.id && x.term && x.meaning_it);
    if (!items.length) return json({ error: "Nessun termine valido." }, 400);
    if (items.length > MAX_ITEMS) return json({ error: "Massimo " + MAX_ITEMS + " termini per richiesta." }, 400);

    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      return json({ error: "ANTHROPIC_API_KEY non configurata sul server (Vercel > Settings > Environment Variables)." }, 500);
    }

    const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
    let res;
    try {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 4000,
          system: SYSTEM_PROMPT,
          messages: [{ role: "user", content: JSON.stringify(items) }],
        }),
      });
    } catch (e) {
      return json({ error: "Chiamata ad Anthropic fallita: " + e.message }, 502);
    }

    let data;
    try {
      data = await res.json();
    } catch (e) {
      return json({ error: "Risposta di Anthropic non leggibile." }, 502);
    }
    // Contatore globale: anche una risposta di errore puo avere consumato token.
    if (data && data.usage) await recordSpend("distractors", tokenCost(data.usage, priceFor(model)));
    if (!res.ok) {
      const detail = (data && data.error && data.error.message) || "HTTP " + res.status;
      return json({ error: detail }, 502);
    }

    const raw = (data.content || [])
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    // Tollera testo o backtick attorno al JSON: prende dal primo "{" all'ultimo "}".
    const clean = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
    const a = clean.indexOf("{");
    const b = clean.lastIndexOf("}");

    let parsed;
    try {
      parsed = JSON.parse(a >= 0 && b > a ? clean.slice(a, b + 1) : clean);
    } catch (e) {
      return json({ error: "Risposta dell'IA non interpretabile come JSON." }, 502);
    }

    // Solo id richiesti, solo terne complete; il termine giusto non puo essere un distrattore.
    const byId = new Map(items.map((x) => [x.id, x]));
    const results = (Array.isArray(parsed && parsed.results) ? parsed.results : [])
      .map((r) => {
        const item = byId.get(str(r && r.id));
        if (!item) return null;
        const t = item.term.toLowerCase().replace(/^to\s+/, "");
        const en = triple(r.distractors_en).filter((d) => d.toLowerCase().replace(/^to\s+/, "") !== t);
        const short = str(r.meaning_short);
        const it = triple(r.distractors_it).filter((d) => d !== item.meaning_it && d !== short);
        return short && short.length <= 80 && en.length === 3 && it.length === 3
          ? { id: item.id, meaning_short: short, distractors_it: it, distractors_en: en }
          : null;
      })
      .filter(Boolean);

    return json({ results }, 200);
  },
};
