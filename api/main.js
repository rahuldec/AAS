// Single API endpoint: POST /api/main  { op: 'patients.search', args: {...} }
// One function keeps us far under Vercel's function-count limit.
const { db, ready } = require('../lib/db');
const { readSession } = require('../lib/auth');
const ops = require('../lib/ops');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  // JSON-only requests can't be forged by a plain cross-site form (CSRF).
  if (!String(req.headers['content-type'] || '').includes('application/json'))
    return res.status(415).json({ error: 'Send JSON' });
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const def = Object.prototype.hasOwnProperty.call(ops, body.op) ? ops[body.op] : null;
    if (!def) return res.status(404).json({ error: 'Unknown operation' });

    await ready();
    const sql = db();
    let me = null;
    if (def.roles !== 'public') {
      const id = readSession(req);
      if (id) [me] = await sql`select s.*, b.name branch_name from staff s join branches b on b.id = s.branch_id where s.id = ${id} and s.active`;
      if (!me) return res.status(401).json({ error: 'Please log in' });
      // Doctors have full admin access (clinic decision).
      // roles 'admin' = the Admin page (members, audit log): admins only, not doctors.
      const allowed = def.roles === 'admin' ? me.role === 'admin'
        : def.roles === 'any' || ['admin', 'doctor'].includes(me.role) || def.roles.includes(me.role);
      if (!allowed)
        return res.status(403).json({ error: 'Your role cannot do this' });
    }
    const out = await def.fn({ sql, me, req, res }, body.args || {});
    res.status(200).json(out === undefined ? { ok: true } : out);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    if (e.code === '23505') return res.status(409).json({ error: 'That value already exists (' + (e.constraint_name || e.detail || 'duplicate') + ')' });
    if (e instanceof SyntaxError) return res.status(400).json({ error: 'Bad JSON' });
    console.error(e);
    res.status(500).json({ error: 'Server error: ' + e.message });
  }
};
