// Passwords the app manages (one per Immich account). Encrypted with the OS keyring
// via Electron safeStorage (GNOME Keyring/KWallet on Linux, DPAPI on Windows). If the
// keyring isn't reachable, falls back to AES-256-GCM with a key file only this user
// can read. The file remembers which method encrypted it.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { dataRoot } from './store';

export interface Cipher {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
}

export class FileKeyCipher implements Cipher {
  constructor(private keyFile = path.join(dataRoot(), 'secret.key')) {}
  private key(): Buffer {
    if (!fs.existsSync(this.keyFile)) {
      fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
      fs.writeFileSync(this.keyFile, crypto.randomBytes(32), { mode: 0o600 });
    }
    return fs.readFileSync(this.keyFile);
  }
  isEncryptionAvailable() { return true; }
  encryptString(s: string) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key(), iv);
    const body = Buffer.concat([c.update(s, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]);
  }
  decryptString(b: Buffer) {
    const d = crypto.createDecipheriv('aes-256-gcm', this.key(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
}

const TAG_KEYRING = 0x4b, TAG_FILE = 0x46; // 'K', 'F'

export class SecretStore {
  private file: string;
  private fallback: Cipher;
  constructor(private keyring: Cipher, file = path.join(dataRoot(), 'secrets.bin'), fallback?: Cipher) {
    this.file = file;
    this.fallback = fallback || new FileKeyCipher(path.join(path.dirname(file), 'secret.key'));
  }

  /** 'keyring' or 'file', for showing in the UI */
  get method() { return this.keyring.isEncryptionAvailable() ? 'keyring' : 'file'; }

  private readAll(): Record<string, string> {
    if (!fs.existsSync(this.file)) return {};
    const b = fs.readFileSync(this.file);
    const tag = b[0], body = b.subarray(1);
    if (tag === TAG_FILE) return JSON.parse(this.fallback.decryptString(body));
    if (tag === TAG_KEYRING) {
      if (!this.keyring.isEncryptionAvailable()) throw new Error('The system keyring is locked or not running. Log in to your desktop normally and try again.');
      return JSON.parse(this.keyring.decryptString(body));
    }
    throw new Error('The app\'s password file is damaged.');
  }

  private writeAll(v: Record<string, string>) {
    const useKeyring = this.keyring.isEncryptionAvailable();
    const body = (useKeyring ? this.keyring : this.fallback).encryptString(JSON.stringify(v));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', Buffer.concat([Buffer.from([useKeyring ? TAG_KEYRING : TAG_FILE]), body]), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }

  get(key: string): string | undefined { return this.readAll()[key]; }
  set(key: string, value: string) { const all = this.readAll(); all[key] = value; this.writeAll(all); }
  setMany(kv: Record<string, string>) { this.writeAll({ ...this.readAll(), ...kv }); }
}
