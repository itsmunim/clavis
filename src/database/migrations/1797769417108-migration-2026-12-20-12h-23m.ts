import type { MigrationInterface, QueryRunner } from "typeorm";

export class Migration2026122012h23m1797769417108 implements MigrationInterface {
    name = 'Migration2026122012h23m1797769417108'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "api_clients" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "client_id" text NOT NULL, "name" text NOT NULL, "client_secret_hash" text NOT NULL, "scopes" jsonb NOT NULL DEFAULT '[]', "tenants" jsonb NOT NULL DEFAULT '[]', "status" text NOT NULL DEFAULT 'ACTIVE', "created_by" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "api_clients_client_id_unique" UNIQUE ("client_id"), CONSTRAINT "api_clients_status_check" CHECK (status IN ('ACTIVE', 'DISABLED')), CONSTRAINT "PK_ef2d5ef0eb5e9a6ddc67cfa310e" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "api_clients_status_idx" ON "api_clients"  ("status") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."api_clients_status_idx"`);
        await queryRunner.query(`DROP TABLE "api_clients"`);
    }

}
