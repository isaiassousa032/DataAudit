import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  ExternalConnectorProfile,
  ExternalConnectorSecrets,
  SaveConnectorProfileInput,
} from '@/core/types';

export interface SecretCryptoBackend {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

interface StoredConnectorRecord {
  profile: Omit<ExternalConnectorProfile, 'hasSecret'>;
  encryptedSecrets?: string;
}

interface VaultFilePayload {
  version: 1;
  connectors: Record<string, StoredConnectorRecord>;
  namedSecrets: Record<string, string>;
}

/**
 * Fallback AES-256-GCM local derivado de identidade da máquina caso `safeStorage`
 * não esteja disponível (ex.: Linux headless ou testes unitários fora do Electron).
 */
export function createAesFallbackCryptoBackend(seedMaterial?: string): SecretCryptoBackend {
  const seed = seedMaterial ?? `dataaudit-vault:${os.hostname()}:${os.userInfo().username}`;
  const key = crypto.createHash('sha256').update(seed).digest();

  return {
    encrypt(plaintext: string): string {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `aes:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
    },
    decrypt(ciphertext: string): string {
      const parts = ciphertext.split(':');
      if (parts.length !== 4 || parts[0] !== 'aes') {
        throw new Error('Formato de segredo criptografado inválido.');
      }
      const iv = Buffer.from(parts[1], 'base64');
      const tag = Buffer.from(parts[2], 'base64');
      const data = Buffer.from(parts[3], 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    },
  };
}

/**
 * Cofre de credenciais e API keys criptografado em disco (`credentials.enc.json`).
 * No Desktop Electron, utiliza `safeStorage` (DPAPI no Windows / Keychain no macOS).
 * Segredos nunca são retornados em texto plano ao renderer!
 */
export class CredentialStore {
  private readonly filePath: string;
  private readonly cryptoBackend: SecretCryptoBackend;

  constructor(storageDir: string, cryptoBackend?: SecretCryptoBackend) {
    this.filePath = path.join(storageDir, 'credentials.enc.json');
    this.cryptoBackend = cryptoBackend ?? createAesFallbackCryptoBackend();
  }

  private async readVault(): Promise<VaultFilePayload> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<VaultFilePayload>;
      return {
        version: 1,
        connectors: parsed.connectors ?? {},
        namedSecrets: parsed.namedSecrets ?? {},
      };
    } catch {
      return { version: 1, connectors: {}, namedSecrets: {} };
    }
  }

  private async writeVault(payload: VaultFilePayload): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  async listConnectorProfiles(): Promise<ExternalConnectorProfile[]> {
    const vault = await this.readVault();
    return Object.values(vault.connectors)
      .map((rec) => ({
        ...rec.profile,
        hasSecret: Boolean(rec.encryptedSecrets),
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async saveConnectorProfile(input: SaveConnectorProfileInput): Promise<ExternalConnectorProfile> {
    const vault = await this.readVault();
    const now = new Date().toISOString();
    const id = input.profile.id?.trim() || `conn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const existing = vault.connectors[id];

    const hasIncomingSecrets =
      input.secrets !== undefined &&
      Object.values(input.secrets).some((v) => typeof v === 'string' && v.trim().length > 0);

    let encryptedSecrets = existing?.encryptedSecrets;
    if (hasIncomingSecrets && input.secrets) {
      // Mescla com segredos antigos para não perder campos não reenviados
      let mergedSecrets: ExternalConnectorSecrets = {};
      if (existing?.encryptedSecrets) {
        try {
          mergedSecrets = JSON.parse(
            this.cryptoBackend.decrypt(existing.encryptedSecrets)
          ) as ExternalConnectorSecrets;
        } catch {
          mergedSecrets = {};
        }
      }
      for (const [k, v] of Object.entries(input.secrets)) {
        if (typeof v === 'string' && v.trim().length > 0) {
          mergedSecrets[k as keyof ExternalConnectorSecrets] = v;
        }
      }
      encryptedSecrets = this.cryptoBackend.encrypt(JSON.stringify(mergedSecrets));
    }

    const storedProfile: Omit<ExternalConnectorProfile, 'hasSecret'> = {
      ...input.profile,
      id,
      createdAt: existing?.profile.createdAt ?? now,
      updatedAt: now,
    };

    vault.connectors[id] = {
      profile: storedProfile,
      encryptedSecrets,
    };
    await this.writeVault(vault);

    return {
      ...storedProfile,
      hasSecret: Boolean(encryptedSecrets),
    };
  }

  async getConnectorWithSecrets(id: string): Promise<{
    profile: ExternalConnectorProfile;
    secrets?: ExternalConnectorSecrets;
  } | null> {
    const vault = await this.readVault();
    const rec = vault.connectors[id];
    if (!rec) return null;

    let secrets: ExternalConnectorSecrets | undefined;
    if (rec.encryptedSecrets) {
      const decrypted = this.cryptoBackend.decrypt(rec.encryptedSecrets);
      secrets = JSON.parse(decrypted) as ExternalConnectorSecrets;
    }

    return {
      profile: {
        ...rec.profile,
        hasSecret: Boolean(rec.encryptedSecrets),
      },
      secrets,
    };
  }

  async deleteConnectorProfile(id: string): Promise<boolean> {
    const vault = await this.readVault();
    if (!vault.connectors[id]) return false;
    delete vault.connectors[id];
    await this.writeVault(vault);
    return true;
  }

  // Segredos nomeados reutilizados pela Fase 3C (chaves API BYOK)
  async setNamedSecret(key: string, plaintext: string): Promise<void> {
    const vault = await this.readVault();
    vault.namedSecrets[key] = this.cryptoBackend.encrypt(plaintext);
    await this.writeVault(vault);
  }

  async getNamedSecret(key: string): Promise<string | null> {
    const vault = await this.readVault();
    const enc = vault.namedSecrets[key];
    if (!enc) return null;
    return this.cryptoBackend.decrypt(enc);
  }

  async hasNamedSecret(key: string): Promise<boolean> {
    const vault = await this.readVault();
    return Boolean(vault.namedSecrets[key]);
  }

  async deleteNamedSecret(key: string): Promise<void> {
    const vault = await this.readVault();
    delete vault.namedSecrets[key];
    await this.writeVault(vault);
  }
}
