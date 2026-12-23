// Wayline accounts: a username and password, an OpenStreetMap sign-in, or both on one account.
// Everything lives in one SQLite file. OpenStreetMap tokens pass through to the browser and are never stored.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

function clientAddress(request) {
  const remote = request.socket?.remoteAddress ?? '';
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const forwarded = request.headers['x-forwarded-for'];
  if (loopback && typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  return remote;
}

const day = 86_400_000;
const sessionDays = 60;
const cookieName = 'wayline_session';
const usernamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;
export const minimumPassword = 10;
const maximumPassword = 200;
const scryptSettings = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function accountSettings(env = process.env) {
  const contributions = JSON.parse(readFileSync(new URL('../config/contributions.json', import.meta.url), 'utf8'));
  const trim = (value) => String(value ?? '').trim().replace(/\/+$/, '');
  return {
    database: env.WAYLINE_ACCOUNTS_DB || '.data/accounts.db',
    osmWebsite: trim(env.VITE_OSM_WEBSITE || contributions.osmWebsite),
    osmApi: trim(env.VITE_OSM_API || contributions.osmApi),
    osmClientId: String(env.VITE_OSM_CLIENT_ID || contributions.clientId || '').trim(),
    // Browsers keep Secure cookies on http://localhost too, so this only needs turning off for a plain-http address.
    secureCookies: env.WAYLINE_INSECURE_COOKIES !== '1',
  };
}

const schema = `
  CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY,
    username TEXT UNIQUE COLLATE NOCASE,
    password TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS osm_links (
    account_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
    osm_id INTEGER NOT NULL UNIQUE,
    osm_name TEXT NOT NULL,
    linked_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_by_account ON sessions(account_id);
`;

/** Opens (and if needed creates) the account store. Needs Node 22.13 or newer for node:sqlite. */
export async function openAccountStore(path) {
  const { DatabaseSync } = await import('node:sqlite');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(schema);
  return db;
}

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, scryptSettings, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt);
  return ['scrypt', Math.log2(scryptSettings.N), scryptSettings.r, scryptSettings.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

// Unknown usernames are checked against this, so they take as long as a wrong password.
const decoyHash = hashPassword('wayline-decoy-password');

export async function verifyPassword(password, stored) {
  const parts = String(stored ?? '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, logN, r, p, salt, expected] = parts;
  const want = Buffer.from(expected, 'base64url');
  const key = await new Promise((resolve, reject) => {
    scrypt(password, Buffer.from(salt, 'base64url'), want.length, { N: 2 ** Number(logN), r: Number(r), p: Number(p), maxmem: scryptSettings.maxmem },
      (error, derived) => (error ? reject(error) : resolve(derived)));
  });
  return key.length === want.length && timingSafeEqual(key, want);
}

const sessionHash = (token) => createHash('sha256').update(token).digest('hex');

class AccountError extends Error {
  constructor(status, text, extra = {}) {
    super(text);
    this.status = status;
    this.extra = extra;
  }
}

/** Counts attempts per key in a sliding window, so guessing passwords stays slow. */
function limiter(limit, windowMs) {
  const seen = new Map();
  return {
    blocked(key) {
      const entry = seen.get(key);
      if (!entry || Date.now() - entry.start > windowMs) return false;
      return entry.count >= limit;
    },
    count(key) {
      const now = Date.now();
      const entry = seen.get(key);
      if (!entry || now - entry.start > windowMs) seen.set(key, { start: now, count: 1 });
      else entry.count++;
      if (seen.size > 10_000) seen.delete(seen.keys().next().value);
    },
    clear(key) { seen.delete(key); },
  };
}

function readCookie(request, name) {
  for (const part of String(request.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
}

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16_384) throw new AccountError(413, 'That request is too large.');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    throw new AccountError(400, 'That request could not be read.');
  }
}

function checkUsername(value) {
  const username = String(value ?? '').trim();
  if (!usernamePattern.test(username)) {
    throw new AccountError(400, 'Usernames are 3 to 32 letters, numbers, dots, dashes or underscores, starting with a letter or number.');
  }
  return username;
}

function checkPassword(value) {
  const password = String(value ?? '');
  if (password.length < minimumPassword) throw new AccountError(400, `Passwords need at least ${minimumPassword} characters.`);
  if (password.length > maximumPassword) throw new AccountError(400, `Passwords can be at most ${maximumPassword} characters.`);
  return password;
}

/**
 * The /api/account/* handler. Pass a store from openAccountStore. fetchImpl reaches OpenStreetMap.
 * Requests that are not for accounts go to next().
 */
export function createAccounts(db, settings = accountSettings(), fetchImpl = globalThis.fetch) {
  // Per visitor address, and per username so one account can't be guessed at from many addresses.
  const signIns = limiter(30, 15 * 60_000);
  const usernames = limiter(10, 15 * 60_000);
  const creations = limiter(20, 60 * 60_000);

  const statements = {
    account: db.prepare(`SELECT a.id, a.username, a.password, a.created_at, l.osm_id, l.osm_name
      FROM accounts a LEFT JOIN osm_links l ON l.account_id = a.id WHERE a.id = ?`),
    byUsername: db.prepare('SELECT id, password FROM accounts WHERE username = ?'),
    byOsm: db.prepare(`SELECT a.id, a.password FROM osm_links l JOIN accounts a ON a.id = l.account_id WHERE l.osm_id = ?`),
    create: db.prepare('INSERT INTO accounts (username, password, created_at) VALUES (?, ?, ?)'),
    setCredentials: db.prepare('UPDATE accounts SET username = ?, password = ? WHERE id = ?'),
    setPassword: db.prepare('UPDATE accounts SET password = ? WHERE id = ?'),
    deleteAccount: db.prepare('DELETE FROM accounts WHERE id = ?'),
    link: db.prepare('INSERT INTO osm_links (account_id, osm_id, osm_name, linked_at) VALUES (?, ?, ?, ?)'),
    rename: db.prepare('UPDATE osm_links SET osm_name = ? WHERE osm_id = ?'),
    unlink: db.prepare('DELETE FROM osm_links WHERE account_id = ?'),
    session: db.prepare('SELECT account_id, created_at, expires_at FROM sessions WHERE id = ?'),
    startSession: db.prepare('INSERT INTO sessions (id, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    extendSession: db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?'),
    endSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
    endOtherSessions: db.prepare('DELETE FROM sessions WHERE account_id = ? AND id != ?'),
    expire: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
  };
  statements.expire.run(Date.now());
  let lastSweep = Date.now();

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function describe(id) {
    const row = statements.account.get(id);
    if (!row) return null;
    return {
      id: row.id,
      username: row.username ?? null,
      hasPassword: Boolean(row.password),
      osm: row.osm_id ? { id: row.osm_id, name: row.osm_name } : null,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  function cookie(response, token, maxAge) {
    // No Path: the browser scopes the cookie to the /api/account/ folder it came from, under any site prefix.
    const parts = [`${cookieName}=${token}`, `Max-Age=${maxAge}`, 'HttpOnly', 'SameSite=Lax'];
    if (settings.secureCookies) parts.push('Secure');
    response.setHeader('Set-Cookie', parts.join('; '));
  }

  function currentSession(request) {
    const token = readCookie(request, cookieName);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    const id = sessionHash(token);
    const row = statements.session.get(id);
    if (!row || row.expires_at < Date.now()) return;
    return { id, token, accountId: row.account_id, expiresAt: row.expires_at };
  }

  function startSession(response, accountId) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    statements.startSession.run(sessionHash(token), accountId, now, now + sessionDays * day);
    cookie(response, token, sessionDays * 86_400);
  }

  function endSession(response, session) {
    if (session) statements.endSession.run(session.id);
    cookie(response, '', 0);
  }

  function requireSession(request) {
    const session = currentSession(request);
    if (!session) throw new AccountError(401, 'Sign in first.');
    return session;
  }

  async function checkAccountPassword(accountId, password) {
    const row = statements.account.get(accountId);
    if (!row?.password) return;
    if (!await verifyPassword(String(password ?? ''), row.password)) throw new AccountError(403, 'That password is not right.');
  }

  /** Finishes an OpenStreetMap sign-in that the browser started, and reads who it belongs to. */
  async function osmIdentity(body) {
    const code = String(body.code ?? '');
    const verifier = String(body.verifier ?? '');
    let redirect;
    try { redirect = new URL(String(body.redirectUri ?? '')); } catch { redirect = undefined; }
    if (!code || !verifier || !redirect || !/^https?:$/.test(redirect.protocol) || !redirect.pathname.endsWith('/osm-login.html')) {
      throw new AccountError(400, 'This sign-in could not be completed. Start again from Wayline.');
    }
    const token = await fetchImpl(settings.osmWebsite + '/oauth2/token', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: redirect.href, client_id: settings.osmClientId, code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!token.ok) throw new AccountError(502, 'OpenStreetMap could not complete the sign-in. Start again from Wayline.');
    const { access_token: accessToken } = await token.json();
    if (!accessToken) throw new AccountError(502, 'OpenStreetMap could not complete the sign-in.');
    const details = await fetchImpl(settings.osmApi + '/api/0.6/user/details.json', {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!details.ok) throw new AccountError(502, 'Your OpenStreetMap account details are unavailable.');
    const { user } = await details.json();
    if (!Number.isSafeInteger(user?.id) || !user.display_name) throw new AccountError(502, 'Your OpenStreetMap account details are unavailable.');
    return { token: accessToken, user: { id: user.id, name: String(user.display_name) } };
  }

  /** Links an OpenStreetMap account to the signed-in account, folding in an OpenStreetMap-only account of the same person. */
  function linkOsm(accountId, user) {
    return transaction(() => {
      const current = statements.account.get(accountId);
      if (!current) throw new AccountError(401, 'Sign in first.');
      if (current.osm_id === user.id) return;
      if (current.osm_id) {
        throw new AccountError(409, `This account is already linked to ${current.osm_name} on OpenStreetMap. Unlink it first.`);
      }
      const owner = statements.byOsm.get(user.id);
      if (owner?.password) {
        throw new AccountError(409, 'That OpenStreetMap account is already linked to another Wayline account.');
      }
      // An OpenStreetMap-only account holds nothing but the link and its sessions, so merging it is removing it.
      if (owner) statements.deleteAccount.run(owner.id);
      statements.link.run(accountId, user.id, user.name, Date.now());
    });
  }

  const routes = {
    'GET me': (request) => {
      const session = currentSession(request);
      return { account: session ? describe(session.accountId) : null };
    },

    'POST register': async (request, response, body) => {
      if (currentSession(request)) throw new AccountError(409, 'You are already signed in.');
      const address = clientAddress(request);
      if (creations.blocked(address)) throw new AccountError(429, 'Too many new accounts from here. Try again later.');
      const username = checkUsername(body.username);
      const password = checkPassword(body.password);
      const hash = await hashPassword(password);
      let id;
      try {
        id = Number(statements.create.run(username, hash, Date.now()).lastInsertRowid);
      } catch (error) {
        if (/UNIQUE/.test(String(error?.message))) throw new AccountError(409, 'That username is taken.');
        throw error;
      }
      creations.count(address);
      startSession(response, id);
      return { account: describe(id) };
    },

    'POST sign-in': async (request, response, body) => {
      const address = clientAddress(request);
      const username = String(body.username ?? '').trim().toLowerCase();
      if (signIns.blocked(address) || usernames.blocked(username)) {
        throw new AccountError(429, 'Too many sign-in attempts. Wait a few minutes and try again.');
      }
      const row = username ? statements.byUsername.get(username) : undefined;
      const ok = await verifyPassword(String(body.password ?? ''), row?.password ?? await decoyHash);
      if (!row || !ok) {
        signIns.count(address);
        usernames.count(username);
        throw new AccountError(401, 'That username and password don’t match.');
      }
      usernames.clear(username);
      endSession(response, currentSession(request));
      startSession(response, row.id);
      return { account: describe(row.id) };
    },

    'POST sign-out': (request, response) => {
      endSession(response, currentSession(request));
      return { account: null };
    },

    /** Signs in with OpenStreetMap, or links it to the signed-in account when the browser asks to. */
    'POST osm': async (request, response, body) => {
      if (String(body.server ?? '').replace(/\/+$/, '') !== settings.osmApi || !settings.osmClientId) {
        // The browser is on another OpenStreetMap server (the test server): it finishes the sign-in itself.
        throw new AccountError(400, 'Wayline accounts use the main OpenStreetMap server.', { fallback: true });
      }
      const session = currentSession(request);
      const identity = await osmIdentity(body);
      let account = session ? describe(session.accountId) : null;
      let linkError;
      if (session && body.link === true) {
        try {
          linkOsm(session.accountId, identity.user);
        } catch (error) {
          if (!(error instanceof AccountError)) throw error;
          linkError = error.message;
        }
        account = describe(session.accountId);
      } else if (!session) {
        const owner = statements.byOsm.get(identity.user.id);
        const id = owner?.id ?? transaction(() => {
          const created = Number(statements.create.run(null, null, Date.now()).lastInsertRowid);
          statements.link.run(created, identity.user.id, identity.user.name, Date.now());
          return created;
        });
        startSession(response, id);
        account = describe(id);
      }
      statements.rename.run(identity.user.name, identity.user.id);
      if (account) account = describe(account.id);
      return { token: identity.token, user: identity.user, account, linkError };
    },

    'POST osm/unlink': (request) => {
      const session = requireSession(request);
      const row = statements.account.get(session.accountId);
      if (!row.password) throw new AccountError(400, 'Add a username and password first, so you can still sign in.');
      statements.unlink.run(session.accountId);
      return { account: describe(session.accountId) };
    },

    /** Turns an OpenStreetMap-only account into a full Wayline account. */
    'POST credentials': async (request, response, body) => {
      const session = requireSession(request);
      const row = statements.account.get(session.accountId);
      if (row.username) throw new AccountError(409, 'This account already has a username.');
      const username = checkUsername(body.username);
      const hash = await hashPassword(checkPassword(body.password));
      try {
        statements.setCredentials.run(username, hash, session.accountId);
      } catch (error) {
        if (/UNIQUE/.test(String(error?.message))) throw new AccountError(409, 'That username is taken.');
        throw error;
      }
      return { account: describe(session.accountId) };
    },

    'POST password': async (request, response, body) => {
      const session = requireSession(request);
      const row = statements.account.get(session.accountId);
      if (!row.password) throw new AccountError(400, 'Add a username and password first.');
      const address = clientAddress(request);
      if (signIns.blocked(address)) throw new AccountError(429, 'Too many attempts. Wait a few minutes and try again.');
      const password = checkPassword(body.password);
      try {
        await checkAccountPassword(session.accountId, body.current);
      } catch (error) {
        signIns.count(address);
        throw error;
      }
      statements.setPassword.run(await hashPassword(password), session.accountId);
      statements.endOtherSessions.run(session.accountId, session.id);
      return { account: describe(session.accountId) };
    },

    'POST delete': async (request, response, body) => {
      const session = requireSession(request);
      const address = clientAddress(request);
      if (signIns.blocked(address)) throw new AccountError(429, 'Too many attempts. Wait a few minutes and try again.');
      try {
        await checkAccountPassword(session.accountId, body.password);
      } catch (error) {
        signIns.count(address);
        throw error;
      }
      statements.deleteAccount.run(session.accountId);
      cookie(response, '', 0);
      return { account: null };
    },
  };

  function send(response, status, body) {
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Wayline-Accounts', '1');
    response.end(JSON.stringify(body));
  }

  return async function accounts(request, response, next) {
    const url = new URL(request.url ?? '/', 'http://wayline.invalid');
    const match = /\/api\/account\/(.+)$/.exec(url.pathname);
    if (!match) {
      if (next) next();
      else send(response, 404, { error: 'Not found.' });
      return;
    }
    if (Date.now() - lastSweep > 60 * 60_000) {
      lastSweep = Date.now();
      statements.expire.run(lastSweep);
    }
    const route = routes[`${request.method} ${match[1]}`];
    if (!route) {
      send(response, 404, { error: 'Not found.' });
      return;
    }
    try {
      if (request.method !== 'GET') {
        // Forms on other sites can't send JSON without a preflight, and this service answers none.
        const type = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        if (type !== 'application/json' || request.headers['sec-fetch-site'] === 'cross-site') {
          throw new AccountError(403, 'That request was refused.');
        }
      }
      const body = request.method === 'GET' ? {} : await readBody(request);
      const session = currentSession(request);
      // Sessions in use slide forward a day at a time.
      if (session && session.expiresAt - Date.now() < (sessionDays - 1) * day && match[1] === 'me') {
        statements.extendSession.run(Date.now() + sessionDays * day, session.id);
        cookie(response, session.token, sessionDays * 86_400);
      }
      send(response, 200, await route(request, response, body));
    } catch (error) {
      if (error instanceof AccountError) send(response, error.status, { error: error.message, ...error.extra });
      else {
        console.error('Wayline accounts:', error);
        send(response, error?.name === 'TimeoutError' || error?.name === 'TypeError' ? 502 : 500,
          { error: 'Something went wrong. Try again.' });
      }
    }
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const settings = accountSettings();
  const port = Number(process.env.WAYLINE_ACCOUNTS_PORT || 8099);
  const handler = createAccounts(await openAccountStore(settings.database), settings);
  createServer((request, response) => {
    handler(request, response).catch(() => {
      if (!response.headersSent) response.statusCode = 500;
      response.end();
    });
  }).listen(port, '127.0.0.1', () => {
    console.log(`Wayline accounts on http://127.0.0.1:${port} (${settings.database})`);
  });
}
