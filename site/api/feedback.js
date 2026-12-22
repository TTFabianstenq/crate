// Passes feedback from Crate to a private Discord channel. The webhook link lives only in the DISCORD_FEEDBACK setting on Vercel.
const LINK = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/;
const KINDS = { idea: ['Idea', 0x5aa2ff], bug: ['Something is broken', 0xff5a5a], other: ['Feedback', 0xff6a3d] };
const seen = new Map(), WINDOW = 6e5; // kept in memory only, to slow down spam
function busy(who, max) {
  const now = Date.now(); if (seen.size > 5000) seen.clear();
  const t = (seen.get(who) || []).filter(x => now - x < WINDOW); if (t.length >= max) return true;
  t.push(now); seen.set(who, t); return false;
}
const str = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, n) : '';
const plain = t => t.replace(/([\\`*_~|>\[\]<])/g, '\\$1');
module.exports = async (req, res) => {
  const say = (code, error) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(error ? { error } : { ok: true })); };
  if (req.method !== 'POST') return say(405, 'Use POST.');
  if (!/^application\/json/i.test(req.headers['content-type'] || '')) return say(415, 'Send JSON.');
  let b; try { b = req.body; } catch { return say(400, "That didn't come through properly."); }
  if (!b || typeof b !== 'object') return say(400, "That didn't come through properly.");
  const text = str(b.text, 1500), contact = str(b.contact, 100), info = str(b.info, 900), version = str(b.version, 20), kind = Object.hasOwn(KINDS, b.kind) ? b.kind : 'other';
  if (text.length < 3) return say(400, 'Write a little more first.');
  const hook = (process.env.DISCORD_FEEDBACK || '').trim(); if (!LINK.test(hook)) return say(503, "Feedback isn't switched on yet. Try again later.");
  if (busy('ip ' + (req.headers['x-real-ip'] || '?'), 5) || busy('all', 40)) return say(429, 'Too much feedback at once. Try again in 10 minutes.');
  const fields = []; if (contact) fields.push({ name: 'Reply to', value: plain(contact) }); if (info) fields.push({ name: 'App details', value: '```\n' + info.replace(/`/g, "'") + '\n```' });
  let r; try { r = await fetch(hook + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ username: 'Crate feedback', allowed_mentions: { parse: [] }, embeds: [{ title: KINDS[kind][0], color: KINDS[kind][1], description: plain(text), fields, footer: { text: 'Crate ' + (version || '?') }, timestamp: new Date().toISOString() }] }) }); } catch { return say(502, "Couldn't send it. Try again in a moment."); }
  if (r.ok) return say(200); console.error('Discord answered ' + r.status);
  return r.status === 429 ? say(429, 'Too much feedback at once. Try again in a minute.') : say(502, "Couldn't send it. Try again later.");
};
