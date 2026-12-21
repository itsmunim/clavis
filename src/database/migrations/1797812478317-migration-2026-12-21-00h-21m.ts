import type { MigrationInterface, QueryRunner } from "typeorm";

export class Migration2026122100h21m1797812478317 implements MigrationInterface {
    name = 'Migration2026122100h21m1797812478317'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "templates" ADD "format" text NOT NULL DEFAULT 'json'`);
        await queryRunner.query(`ALTER TABLE "templates" ADD CONSTRAINT "templates_format_check" CHECK (format IN ('json', 'yaml'))`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "templates" DROP CONSTRAINT "templates_format_check"`);
        await queryRunner.query(`ALTER TABLE "templates" DROP COLUMN "format"`);
    }

}
