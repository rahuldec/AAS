const postgres = require('postgres');
const schema = require('./schema');

let sql = null;
let schemaReady = null;

function db() {
  if (!sql) {
    // Vercel's Neon integration sets DATABASE_URL (and POSTGRES_URL).
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw Object.assign(new Error('DATABASE_URL is not set'), { status: 500 });
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    sql = postgres(url, { max: 1, idle_timeout: 20, prepare: false, ssl: local ? false : 'require', onnotice: () => {} });
  }
  return sql;
}

function ready() {
  if (!schemaReady) schemaReady = db().unsafe(schema).catch(e => { schemaReady = null; throw e; });
  return schemaReady;
}

module.exports = { db, ready };
