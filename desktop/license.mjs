// PocketCloud licensing through Dodo Payments' public license endpoints (no API key ships in the app).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Test mode until launch. For live: https://live.dodopayments.com, the live product, and the live checkout.
export const DODO_API = process.env.CLOUDLAB_DODO_API || 'https://test.dodopayments.com';
export const PRODUCT_ID = process.env.CLOUDLAB_PRODUCT_ID || 'pdt_0Nrq1qYfnyNr15Ia5Ojwz';
export const CHECKOUT_URL = process.env.CLOUDLAB_CHECKOUT_URL || `https://test.checkout.dodopayments.com/buy/${PRODUCT_ID}?quantity=1`;

// The app works offline; a license that was valid keeps working this long without reaching Dodo.
const OFFLINE_GRACE_MS = 30 * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const TRIAL_DAYS = 30;

export class License {
  constructor(dir) {
    this.file = path.join(dir, 'license.json');
    this.trialFile = path.join(dir, 'trial.json');
  }

  /** Starts the free trial on first use. Returns { ok, daysLeft }. */
  trial(now = Date.now()) {
    let saved = null;
    try {
      saved = JSON.parse(fs.readFileSync(this.trialFile, 'utf8'));
    } catch {}
    const startedAt = Date.parse(saved?.startedAt) || now;
    // Time only moves forward, so setting the clock back doesn't extend the trial.
    const seenAt = Math.max(Date.parse(saved?.seenAt) || 0, startedAt, now);
    fs.mkdirSync(path.dirname(this.trialFile), { recursive: true });
    fs.writeFileSync(this.trialFile, JSON.stringify({ startedAt: new Date(startedAt).toISOString(), seenAt: new Date(seenAt).toISOString() }, null, 2), { mode: 0o600 });
    const daysLeft = Math.max(0, Math.ceil((startedAt + TRIAL_DAYS * DAY_MS - seenAt) / DAY_MS));
    return { ok: daysLeft > 0, daysLeft };
  }

  read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return null;
    }
  }

  write(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(data, null, 2), { mode: 0o600 });
  }

  clear() {
    fs.rmSync(this.file, { force: true });
  }

  async call(endpoint, body) {
    const res = await fetch(`${DODO_API}/licenses/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    return { ok: res.ok, status: res.status, json, text };
  }

  /** Activates this computer. Returns { ok, error }. */
  async activate(rawKey) {
    const key = String(rawKey || '').trim();
    if (!key) return { ok: false, error: 'Paste your license key.' };
    let r;
    try {
      r = await this.call('activate', { license_key: key, name: `PocketCloud on ${os.hostname().replace(/\.local$/, '')}` });
    } catch {
      return { ok: false, error: "Couldn't reach the license server. Check your internet connection and try again." };
    }
    if (!r.ok) {
      const msg = r.json?.message || r.text || '';
      if (r.status === 429) return { ok: false, error: 'Too many attempts. Wait a minute, then try again.' };
      if (/limit|maximum|exceed/i.test(msg)) return { ok: false, error: 'This key is already active on 3 computers. Deactivate it on one of them first (License… in the menu).' };
      if (r.status === 404 || /not found|invalid/i.test(msg)) return { ok: false, error: "That key wasn't found. Check it against the email from Dodo Payments." };
      return { ok: false, error: msg || `Activation failed (${r.status}).` };
    }
    if (r.json?.product?.product_id && r.json.product.product_id !== PRODUCT_ID) {
      return { ok: false, error: "That key is for a different product, not PocketCloud." };
    }
    this.write({
      key,
      instanceId: r.json.id,
      email: r.json.customer?.email || '',
      name: r.json.customer?.name || '',
      activatedAt: new Date().toISOString(),
      validatedAt: new Date().toISOString(),
    });
    return { ok: true };
  }

  /** Checks the saved license. Returns { ok, reason } where reason explains a failure. */
  async check() {
    const lic = this.read();
    if (!lic?.key || !lic.instanceId) return { ok: false, reason: 'none' };
    try {
      const r = await this.call('validate', { license_key: lic.key, license_key_instance_id: lic.instanceId });
      if (r.ok && r.json?.valid === true) {
        this.write({ ...lic, validatedAt: new Date().toISOString() });
        return { ok: true };
      }
      if (r.ok || (r.status >= 400 && r.status < 500)) {
        this.clear();
        return { ok: false, reason: 'invalid' };
      }
    } catch {
      // offline: fall through to the grace period
    }
    const last = Date.parse(lic.validatedAt || lic.activatedAt || 0);
    return Date.now() - last < OFFLINE_GRACE_MS ? { ok: true, offline: true } : { ok: false, reason: 'offline' };
  }

  /** Frees this computer's activation so the key can be used elsewhere. */
  async deactivate() {
    const lic = this.read();
    if (!lic) return { ok: true };
    try {
      await this.call('deactivate', { license_key: lic.key, license_key_instance_id: lic.instanceId });
    } catch {}
    this.clear();
    return { ok: true };
  }
}
