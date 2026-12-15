// License management for Plugr (Polar integration).
//
// Lemon Squeezy, the original processor, stops processing on March 31,
// 2027 and its license keys stop working with it, so Plugr sells through
// Polar (merchant of record, built-in license keys). Polar's license-key
// endpoints under /v1/customer-portal/ need NO secret token, so the app
// talks to Polar directly and Plugr still needs no server of its own.
//
//   1. User buys on Polar's checkout and gets a key by email (and in
//      Polar's customer portal).
//   2. User pastes the key into Preferences -> License -> Activate.
//   3. We POST /license-keys/activate with the key, our organization id,
//      a label the user sees in their portal, and a `conditions` object
//      holding this Mac's fingerprint hash. Polar enforces the 3-Mac
//      limit and returns an activation id.
//   4. We immediately validate with that activation id, which tells us
//      the key's benefit (one benefit per plan, mapped to a tier below)
//      and its expiry. The result is HMAC-signed into userData/license.json
//      so later launches need no network.
//   5. Every 7 days we validate again. A 404 means the key was revoked,
//      refunded, expired, or the subscription ended: drop it. A network
//      failure starts the 30-day offline grace window.
//   6. Deactivate frees this Mac's slot (activation id).
//   7. Polar's activate doesn't dedupe: activating the same key on the same
//      Mac again (after deleting Plugr's data, or re-entering the key) would
//      take a second slot. So the activation id is also kept in the login
//      Keychain, keyed by a hash of the license key, which survives losing
//      Plugr's data folder. Before activating we try that id (and the one in
//      license.json) with this Mac's conditions; if Polar still accepts it,
//      we reuse it instead of creating a new activation.
//
// The organization id and benefit ids are identifiers, not secrets:
// Polar's docs describe these endpoints as safe for "a desktop
// application". Never put a Polar ACCESS TOKEN in this file.

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// ---------- Configuration (fill in before production) ----------

// PLUGR_POLAR_SANDBOX=1 points a dev build at Polar's sandbox, whose
// organization and benefits are separate objects with their own ids.
const USE_SANDBOX = process.env.PLUGR_POLAR_SANDBOX === '1';
const POLAR_API_BASE = USE_SANDBOX ? 'https://sandbox-api.polar.sh' : 'https://api.polar.sh';
const POLAR_API_VERSION = '2026-10';

const POLAR = USE_SANDBOX
  ? {
      organizationId: '',          // TODO: sandbox org id
      benefitToTier: {},           // TODO: sandbox benefit id -> tier
    }
  : {
      organizationId: '0e336bca-e74b-420f-bfe4-fe2dbf3ffe21',   // Polar org "plugr-app"
      // One License Keys benefit per plan, so a key says which plan it is.
      benefitToTier: {
        'cf8709b6-1b5a-4f76-adde-04f89c7fc133': 'monthly',
        '33264c06-e8f1-45ce-ab5b-5892be5d6cfd': 'annual',
        'd8737433-3de9-4af1-841f-bcb43240972c': 'lifetime',
      },
    };

// HMAC secret for signing the locally-cached license token. Same
// rationale as the trial-signing secret — defeats trivial JSON edits,
// not a determined attacker. Rotating this invalidates every cached
// license, so DON'T rotate it without writing a migration.
const TOKEN_SIGNING_SECRET = 'plugr-license-v1-rotate-only-with-migration';

const LICENSE_FILENAME = 'license.json';
const VALIDATE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;   // 7 days
const OFFLINE_GRACE_MS     = 30 * 24 * 60 * 60 * 1000;  // 30 days

// ---------- Device fingerprint ----------

let cachedFingerprint = null;

/**
 * Returns a stable device fingerprint hash for this Mac. Uses the
 * IOPlatformUUID + hardware model — both survive macOS reinstalls
 * tied to the same hardware, but change if you migrate to a new Mac
 * (which is what we want for seat counting).
 */
function getDeviceFingerprint() {
  if (cachedFingerprint) return cachedFingerprint;
  let platformUUID = '';
  let hwModel = '';
  try {
    const ioreg = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 2000 });
    const m = ioreg.match(/IOPlatformUUID"\s*=\s*"([^"]+)"/);
    if (m) platformUUID = m[1];
  } catch { /* tolerate */ }
  try {
    hwModel = execFileSync('sysctl', ['-n', 'hw.model'], { encoding: 'utf8', timeout: 2000 }).trim();
  } catch { /* tolerate */ }
  // If both reads failed (extremely unusual), fall back to hostname so
  // we at least produce a stable-ish value rather than 0-length input.
  if (!platformUUID && !hwModel) {
    try { hwModel = require('node:os').hostname(); } catch { /* tolerate */ }
  }
  cachedFingerprint = crypto.createHash('sha256')
    .update(platformUUID + '|' + hwModel)
    .digest('hex');
  return cachedFingerprint;
}

// ---------- Local token store ----------

function tokenFilePath(userDataDir) {
  return path.join(userDataDir, LICENSE_FILENAME);
}

function signToken(payload) {
  // Sign every field except `sig` itself so the verification step is
  // hash(payload-without-sig) === payload.sig.
  const { sig, ...rest } = payload;
  return crypto.createHmac('sha256', TOKEN_SIGNING_SECRET)
    .update(JSON.stringify(rest))
    .digest('hex');
}

function verifyToken(payload) {
  if (!payload || !payload.sig) return false;
  const expected = signToken(payload);
  return expected === payload.sig;
}

async function readToken(userDataDir) {
  try {
    const raw = await fs.readFile(tokenFilePath(userDataDir), 'utf8');
    const data = JSON.parse(raw);
    if (!verifyToken(data)) return null;
    return data;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    console.warn('[license] failed to read token:', err.message);
    return null;
  }
}

async function writeToken(userDataDir, payload) {
  await fs.mkdir(userDataDir, { recursive: true });
  const signed = { ...payload, sig: signToken(payload) };
  await fs.writeFile(tokenFilePath(userDataDir), JSON.stringify(signed, null, 2), 'utf8');
  return signed;
}

async function deleteToken(userDataDir) {
  try { await fs.unlink(tokenFilePath(userDataDir)); return true; }
  catch (err) { if (err.code === 'ENOENT') return true; throw err; }
}

// ---------- Polar API (uses Node's global fetch, Node 18+) ----------

async function polarPost(endpoint, body) {
  const url = `${POLAR_API_BASE}/v1/customer-portal/license-keys${endpoint}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Accept':        'application/json',
      'Content-Type':  'application/json',
      'Polar-Version': POLAR_API_VERSION,
    },
    body: JSON.stringify({ organization_id: POLAR.organizationId, ...body }),
    // Hard ceiling so the UI never sticks forever.
    signal: AbortSignal.timeout(15000),
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function errorDetail(data) {
  if (!data) return '';
  if (typeof data.detail === 'string') return data.detail;
  if (Array.isArray(data.detail)) return data.detail.map((d) => d && d.msg).filter(Boolean).join('; ');
  return data.error || data.message || '';
}

// Conditions are sent on activate and again on every validate: Polar
// only validates an activation when they match, so a key's activation
// can't be copied to another Mac along with license.json.
function deviceConditions(fingerprint) {
  return { device: fingerprint.slice(0, 32) };
}

function deviceLabel() {
  let model = '';
  try { model = execFileSync('sysctl', ['-n', 'hw.model'], { encoding: 'utf8', timeout: 2000 }).trim(); } catch { /* tolerate */ }
  return model ? `Plugr on ${model}` : 'Plugr on a Mac';
}

// ---------- Remembered activation (login Keychain) ----------

const KEYCHAIN_SERVICE = 'co.plugr.license-activation';
// The account name is a hash, so the Keychain never holds the key itself.
// The stored value is Polar's activation id, which is not a secret: it's
// useless without the key and this Mac's conditions.
function keychainAccount(key) {
  return crypto.createHash('sha256').update(`plugr|${key}`).digest('hex').slice(0, 40);
}
function rememberActivation(key, activationId) {
  if (process.platform !== 'darwin' || !activationId) return;
  try {
    execFileSync('security', ['add-generic-password', '-U', '-s', KEYCHAIN_SERVICE, '-a', keychainAccount(key), '-l', 'Plugr license activation', '-w', String(activationId)],
      { timeout: 4000, stdio: 'ignore' });
  } catch { /* best effort */ }
}
function recallActivation(key) {
  if (process.platform !== 'darwin') return null;
  try {
    return execFileSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', keychainAccount(key), '-w'],
      { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}
function forgetActivation(key) {
  if (process.platform !== 'darwin') return;
  try {
    execFileSync('security', ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', keychainAccount(key)], { timeout: 4000, stdio: 'ignore' });
  } catch { /* not there */ }
}

// ---------- Public API ----------

/**
 * Try to activate a license key. Wires the result into local storage
 * and returns the entitlement shape the renderer cares about.
 *
 * Errors:
 *   - 'invalid'   — wrong/disabled key
 *   - 'seats'     — license is at its seat limit; user must deactivate
 *                   a previous device first via the customer portal
 *   - 'network'   — couldn't reach Polar; try again later
 *   - 'unknown'   — anything else (with the raw status code attached)
 */
async function activate(userDataDir, licenseKey) {
  if (!licenseKey || typeof licenseKey !== 'string') {
    return { ok: false, error: 'invalid', message: 'Enter your license key.' };
  }
  if (!POLAR.organizationId) {
    return { ok: false, error: 'unknown', message: 'Licensing isn\u2019t configured in this build.' };
  }
  const key = licenseKey.trim();
  const fingerprint = getDeviceFingerprint();
  const conditions = deviceConditions(fingerprint);

  // This Mac may already hold an activation for this key (see 7 above).
  const candidates = [];
  const existing = await readToken(userDataDir).catch(() => null);
  if (existing && existing.provider === 'polar' && existing.licenseKey === key && existing.instanceId) candidates.push(existing.instanceId);
  const remembered = recallActivation(key);
  if (remembered && !candidates.includes(remembered)) candidates.push(remembered);
  for (const prior of candidates) {
    let v;
    try { v = await polarPost('/validate', { key, activation_id: prior, conditions }); } catch { v = null; }
    if (v && v.ok && v.data) {
      return finishActivation(userDataDir, { key, activationId: prior, fingerprint, info: v.data, reused: true });
    }
  }

  let res;
  try {
    res = await polarPost('/activate', { key, label: deviceLabel(), conditions });
  } catch (err) {
    return { ok: false, error: 'network', message: 'Could not reach the licensing server. Check your internet and try again.' };
  }
  if (!res.ok) {
    const msg = errorDetail(res.data);
    if (res.status === 404) return { ok: false, error: 'invalid', message: 'That license key wasn\u2019t recognized.' };
    if (res.status === 403) {
      if (/limit/i.test(msg)) return { ok: false, error: 'seats', message: 'This license is already in use on 3 Macs. Deactivate it on one of them first (Preferences \u2192 License), or from your Polar customer portal.' };
      return { ok: false, error: 'invalid', message: 'This license key has been revoked or has expired.' };
    }
    return { ok: false, error: 'unknown', message: msg || `Activation failed (HTTP ${res.status}).` };
  }
  const activationId = res.data && res.data.id;
  // Validate straight away: the activation response doesn't say which
  // plan the key is for; validate returns benefit_id and expires_at.
  let v;
  try {
    v = await polarPost('/validate', { key, activation_id: activationId, conditions });
  } catch (err) {
    v = null;
  }
  const info = (v && v.ok && v.data) || (res.data && res.data.license_key) || {};
  return finishActivation(userDataDir, { key, activationId, fingerprint, info, reused: false });
}

async function finishActivation(userDataDir, { key, activationId, fingerprint, info, reused }) {
  const benefitId = info.benefit_id != null ? String(info.benefit_id) : null;
  const tier = (benefitId && POLAR.benefitToTier[benefitId]) || 'monthly';
  const token = {
    version:        2,
    provider:       'polar',
    licenseKey:     key,
    instanceId:     activationId,
    fingerprint,
    tier,
    benefitId,
    activatedAt:    new Date().toISOString(),
    expiresAt:      info.expires_at || null,
    lastValidated:  new Date().toISOString(),
    inOfflineGrace: false,
  };
  await writeToken(userDataDir, token);
  rememberActivation(key, activationId);
  return { ok: true, reused, entitlements: tokenToEntitlements(token) };
}

/**
 * Validate the cached license against Polar. Called periodically
 * (every 7 days) and on demand from the Preferences "Refresh" button.
 *
 * On network failure, marks the token as `inOfflineGrace: true` (UI
 * shows a warning); if we've been in grace for more than 30 days,
 * downgrades to expired.
 */
async function validate(userDataDir) {
  const token = await readToken(userDataDir);
  if (!token) return { ok: false, error: 'no-license' };
  let res;
  try {
    // A token from the Lemon Squeezy era can't be checked any more.
    if (token.provider !== 'polar') {
      await deleteToken(userDataDir);
      return { ok: false, error: 'revoked' };
    }
    res = await polarPost('/validate', {
      key: token.licenseKey,
      activation_id: token.instanceId,
      conditions: deviceConditions(token.fingerprint),
    });
  } catch (err) {
    return handleValidationNetworkFailure(userDataDir, token);
  }
  // Polar: "Treat any 404 from validate as 'no access'." That covers a
  // revoked, refunded, expired or ended-subscription key.
  if (res.status === 404) {
    await deleteToken(userDataDir);
    forgetActivation(token.licenseKey);
    return { ok: false, error: 'revoked' };
  }
  if (!res.ok || !res.data) return handleValidationNetworkFailure(userDataDir, token);
  // Success — refresh the local token (expiry and plan can change).
  const benefitId = res.data.benefit_id != null ? String(res.data.benefit_id) : token.benefitId;
  const updated = {
    ...token,
    benefitId,
    tier:           (benefitId && POLAR.benefitToTier[benefitId]) || token.tier,
    expiresAt:      res.data.expires_at || null,
    lastValidated:  new Date().toISOString(),
    inOfflineGrace: false,
  };
  await writeToken(userDataDir, updated);
  // Activations made before the Keychain copy existed get one now.
  rememberActivation(token.licenseKey, token.instanceId);
  return { ok: true, entitlements: tokenToEntitlements(updated) };
}

async function handleValidationNetworkFailure(userDataDir, token) {
  const lastValidated = token.lastValidated ? new Date(token.lastValidated).getTime() : 0;
  const elapsed = Date.now() - lastValidated;
  if (elapsed > OFFLINE_GRACE_MS) {
    // Beyond grace — downgrade to expired. We keep the token on disk
    // so the renderer can show what license they HAD; the next
    // successful validate() will reinstate them.
    const expired = { ...token, inOfflineGrace: true, gracePeriodExceeded: true };
    await writeToken(userDataDir, expired);
    return { ok: false, error: 'expired-grace', entitlements: tokenToEntitlements(expired) };
  }
  const inGrace = { ...token, inOfflineGrace: true };
  await writeToken(userDataDir, inGrace);
  return { ok: false, error: 'offline-grace', entitlements: tokenToEntitlements(inGrace) };
}

/**
 * Deactivate this device's seat. Used when the user clicks "Sign out"
 * from the Preferences → License section. Polar frees the slot
 * so they can activate on a different Mac.
 */
async function deactivate(userDataDir) {
  const token = await readToken(userDataDir);
  if (!token) return { ok: true };   // already gone
  try {
    if (token.provider === 'polar' && token.instanceId) {
      await polarPost('/deactivate', { key: token.licenseKey, activation_id: token.instanceId });
    }
  } catch (err) {
    // We still drop the local token even if the remote call failed —
    // worst case, the user has to email support to free the seat,
    // but the local state matches what they asked for.
    console.warn('[license] remote deactivate failed:', err.message);
  }
  if (token.licenseKey) forgetActivation(token.licenseKey);
  await deleteToken(userDataDir);
  return { ok: true };
}

/**
 * Returns the renderer-friendly entitlements snapshot. Always returns
 * a result — no license / expired / etc. are all explicit states.
 * The renderer keys all paid-feature gating off this.
 */
async function getEntitlements(userDataDir) {
  const token = await readToken(userDataDir);
  if (!token) return { tier: 'none', isLicensed: false, isInOfflineGrace: false };
  return tokenToEntitlements(token);
}

function tokenToEntitlements(token) {
  const now = Date.now();
  const expiresAt = token.expiresAt ? new Date(token.expiresAt).getTime() : null;
  const isExpired = expiresAt != null && expiresAt < now;
  const isLicensed = !isExpired && !token.gracePeriodExceeded;
  return {
    tier:               token.tier,
    isLicensed,
    isInOfflineGrace:   !!token.inOfflineGrace,
    gracePeriodExceeded:!!token.gracePeriodExceeded,
    expiresAt:          token.expiresAt,
    activatedAt:        token.activatedAt,
    lastValidated:      token.lastValidated,
    licenseKeyMasked:   maskKey(token.licenseKey),
    seatFingerprint:    token.fingerprint,
  };
}

function maskKey(key) {
  if (!key || key.length < 8) return '';
  return key.slice(0, 4) + '••••' + key.slice(-4);
}

/** Start the background validation worker. Call once on app boot. */
function startBackgroundValidation(userDataDir) {
  // First validation 30 seconds after launch so we don't block boot.
  setTimeout(() => { validate(userDataDir).catch(() => {}); }, 30 * 1000);
  setInterval(() => { validate(userDataDir).catch(() => {}); }, VALIDATE_INTERVAL_MS);
}

module.exports = {
  activate,
  validate,
  deactivate,
  getEntitlements,
  getDeviceFingerprint,
  startBackgroundValidation,
};
