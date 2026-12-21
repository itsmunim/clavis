import type { MigrationInterface, QueryRunner } from "typeorm";

export class Migration2026122102h45m1797815120000 implements MigrationInterface {
    name = 'Migration2026122102h45m1797815120000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "tenants" ADD "last_published_path" text`);
        await queryRunner.query(`ALTER TABLE "secret_groups" ADD "last_published_path" text`);
        await queryRunner.query(`ALTER TABLE "git_destination_batches" ADD "claim_token" uuid`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "git_destination_batches" DROP COLUMN "claim_token"`);
        await queryRunner.query(`ALTER TABLE "secret_groups" DROP COLUMN "last_published_path"`);
        await queryRunner.query(`ALTER TABLE "tenants" DROP COLUMN "last_published_path"`);
    }
}
