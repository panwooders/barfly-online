// Spesa IA complessiva (vedi lib/spend.js).
//
// GET  -> il contatore { usd, calls, since, kinds }
// POST { seed: { usd, calls } } -> importa una sola volta il vecchio totale di
//      "Trova con l'IA" salvato nel browser; ignorato se il contatore esiste gia.
import { readLedger, writeLedger, emptyLedger } from "../lib/spend.js";

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export default {
  async fetch(request) {
    try {
      if (request.method === "GET") {
        return json((await readLedger()) || emptyLedger(), 200);
      }
      if (request.method === "POST") {
        let body;
        try {
          body = await request.json();
        } catch (e) {
          return json({ error: "Corpo della richiesta non valido." }, 400);
        }
        const existing = await readLedger();
        if (existing) return json(existing, 200);
        const seed = body && body.seed;
        const usd = seed && typeof seed.usd === "number" && seed.usd >= 0 && seed.usd < 100 ? seed.usd : 0;
        const calls = seed && Number.isInteger(seed.calls) && seed.calls >= 0 && seed.calls < 10000 ? seed.calls : 0;
        const l = emptyLedger();
        if (calls > 0) {
          l.usd = usd;
          l.calls = calls;
          l.kinds = { context: { usd, calls } };
        }
        await writeLedger(l);
        return json(l, 200);
      }
      return json({ error: "Metodo non consentito." }, 405);
    } catch (e) {
      return json({ error: e.message || String(e) }, 502);
    }
  },
};
