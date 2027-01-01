import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddPlatformRootKeyState1798400000000 implements MigrationInterface {
    name = 'AddPlatformRootKeyState1798400000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "platform_root_key_state" ("id" smallint NOT NULL, "active_fingerprint" text NOT NULL, "previous_fingerprint" text, "rotated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "rotated_by" text, CONSTRAINT "platform_root_key_state_singleton_check" CHECK (id = 1), CONSTRAINT "platform_root_key_state_fingerprint_check" CHECK (active_fingerprint ~ '^[0-9a-f]{64}$'), CONSTRAINT "PK_platform_root_key_state" PRIMARY KEY ("id"))`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "platform_root_key_state"`);
    }

}
