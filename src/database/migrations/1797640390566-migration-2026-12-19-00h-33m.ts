import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const CIPHER = 'aes-256-gcm';

function loadCredentialKey(): Buffer {
  const filePath = process.env.GIT_CREDENTIAL_ENCRYPTION_KEY_FILE;
  if (!filePath) {
    throw new Error(
      'GIT_CREDENTIAL_ENCRYPTION_KEY_FILE is required to migrate existing Git destination credentials',
    );
  }
  const raw = readFileSync(filePath);
  const text = raw.toString('utf8').trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) {
    return Buffer.from(text, 'hex');
  }
  if (/^[A-Za-z0-9+/]{43}=?$/.test(text)) {
    const decoded = Buffer.from(text, 'base64');
    if (decoded.length === KEY_BYTES) {
      return decoded;
    }
  }
  if (raw.length === KEY_BYTES) {
    return raw;
  }
  throw new Error('Git credential encryption key must be 32 bytes encoded as base64, hex, or raw bytes');
}

function decryptV1(
  key: Buffer,
  row: {
    id: string;
    tenant_id: string;
    provider: string;
    credential_ciphertext: Buffer;
    credential_nonce: Buffer;
    credential_auth_tag: Buffer;
  },
): string {
  const decipher = createDecipheriv(CIPHER, key, Buffer.from(row.credential_nonce), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(
    Buffer.from(
      JSON.stringify(['clavis', 'git-credential', 1, row.tenant_id, row.id, row.provider]),
      'utf8',
    ),
  );
  decipher.setAuthTag(Buffer.from(row.credential_auth_tag));
  return Buffer.concat([
    decipher.update(Buffer.from(row.credential_ciphertext)),
    decipher.final(),
  ]).toString('utf8');
}

function encryptV2(
  key: Buffer,
  destinationId: string,
  provider: string,
  plaintext: string,
): { ciphertext: Buffer; nonce: Buffer; authTag: Buffer } {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(
    Buffer.from(JSON.stringify(['clavis', 'git-credential', 2, destinationId, provider]), 'utf8'),
  );
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
  return { ciphertext, nonce, authTag: cipher.getAuthTag() };
}

export class Migration2026121900h33m1797640390566 implements MigrationInterface {
  name = 'Migration2026121900h33m1797640390566';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Preserve tenant links before removing the old tenant_id column. The old
    // model allowed multiple destinations per tenant; the new model links one
    // destination per tenant, so choose the most recent active destination
    // deterministically.
    await queryRunner.query(`ALTER TABLE "tenants" ADD "git_destination_id" uuid`);
    await queryRunner.query(`
      UPDATE "tenants" t
         SET "git_destination_id" = d.id
        FROM (
          SELECT DISTINCT ON (tenant_id) tenant_id, id
            FROM "git_destinations"
           ORDER BY tenant_id,
                    CASE WHEN status IN ('ACTIVE', 'ERROR') THEN 0 ELSE 1 END,
                    created_at DESC,
                    id DESC
        ) d
       WHERE d.tenant_id = t.id
    `);

    // Credentials encrypted before this migration used format version 1 with
    // tenant_id in the AAD. Re-encrypt them with the current format (version 2)
    // before the tenant_id column is removed.
    const rows = (await queryRunner.query(
      `SELECT id, tenant_id, provider, credential_ciphertext, credential_nonce, credential_auth_tag
         FROM "git_destinations"
        ORDER BY id`,
    )) as Array<{
      id: string;
      tenant_id: string;
      provider: string;
      credential_ciphertext: Buffer;
      credential_nonce: Buffer;
      credential_auth_tag: Buffer;
    }>;
    if (rows.length > 0) {
      const key = loadCredentialKey();
      for (const row of rows) {
        const plaintext = decryptV1(key, row);
        const encrypted = encryptV2(key, row.id, row.provider, plaintext);
        await queryRunner.query(
          `UPDATE "git_destinations"
              SET credential_ciphertext = $2,
                  credential_nonce = $3,
                  credential_auth_tag = $4
            WHERE id = $1`,
          [row.id, encrypted.ciphertext, encrypted.nonce, encrypted.authTag],
        );
      }
    }

    await queryRunner.query(`ALTER TABLE "git_destinations" DROP CONSTRAINT "git_destinations_tenant_id_fkey"`);
    await queryRunner.query(`DROP INDEX "public"."git_destinations_tenant_idx"`);
    await queryRunner.query(`ALTER TABLE "git_destinations" DROP COLUMN "tenant_id"`);
    await queryRunner.query(`CREATE INDEX "git_destinations_created_idx" ON "git_destinations"  ("created_at") `);
    await queryRunner.query(`CREATE INDEX "tenants_git_destination_idx" ON "tenants"  ("git_destination_id") `);
    await queryRunner.query(
      `ALTER TABLE "git_destinations" ADD CONSTRAINT "git_destinations_repository_unique" UNIQUE ("provider", "repository_owner_or_group", "repository_name", "branch")`,
    );
    await queryRunner.query(
      `ALTER TABLE "tenants" ADD CONSTRAINT "tenants_git_destination_id_fkey" FOREIGN KEY ("git_destination_id") REFERENCES "git_destinations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "tenants" DROP CONSTRAINT "tenants_git_destination_id_fkey"`);
    await queryRunner.query(`ALTER TABLE "git_destinations" DROP CONSTRAINT "git_destinations_repository_unique"`);
    await queryRunner.query(`DROP INDEX "public"."tenants_git_destination_idx"`);
    await queryRunner.query(`DROP INDEX "public"."git_destinations_created_idx"`);
    await queryRunner.query(`ALTER TABLE "git_destinations" ADD "tenant_id" uuid`);
    await queryRunner.query(`
      UPDATE "git_destinations" d
         SET "tenant_id" = t.id
        FROM "tenants" t
       WHERE t."git_destination_id" = d.id
    `);
    await queryRunner.query(`ALTER TABLE "tenants" DROP COLUMN "git_destination_id"`);
    await queryRunner.query(`CREATE INDEX "git_destinations_tenant_idx" ON "git_destinations" USING btree ("tenant_id", "created_at") `);
    await queryRunner.query(
      `ALTER TABLE "git_destinations" ADD CONSTRAINT "git_destinations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }
}
