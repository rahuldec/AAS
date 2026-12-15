const crypto = require('crypto');

const SESSION_HOURS = 12;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(String(pw), salt, 64).toString('hex');
}

function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw Object.assign(new Error('SESSION_SECRET must be set (32+ characters)'), { status: 500 });
  return s;
}

const mac = payload => crypto.createHmac('sha256', secret()).update(payload).digest('base64url');

function signSession(staffId) {
  const payload = `${staffId}.${Date.now() + SESSION_HOURS * 3600e3}`;
  return `${payload}.${mac(payload)}`;
}

// Returns the staff id from a valid, unexpired session cookie, else null.
function readSession(req) {
  const m = /(?:^|;\s*)aas_session=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [id, exp, sig] = m[1].split('.');
  if (!sig) return null;
  const good = mac(`${id}.${exp}`);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  if (Date.now() > Number(exp)) return null;
  return Number(id);
}

function sessionCookie(req, value, maxAgeSec) {
  const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host || '');
  return `aas_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${local ? '' : '; Secure'}`;
}

module.exports = { hashPassword, verifyPassword, signSession, readSession, sessionCookie, SESSION_HOURS };
