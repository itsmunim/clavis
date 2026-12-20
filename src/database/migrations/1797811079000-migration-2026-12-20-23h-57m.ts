import type { MigrationInterface, QueryRunner } from "typeorm";

export class Migration2026122023h57m1797811079000 implements MigrationInterface {
    name = 'Migration2026122023h57m1797811079000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP CONSTRAINT "git_destinations_repository_unique"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD CONSTRAINT "git_destinations_repository_unique" UNIQUE ("provider", "repository_owner_or_group", "repository_name", "branch")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP CONSTRAINT "git_destinations_repository_unique"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD CONSTRAINT "git_destinations_repository_unique" UNIQUE ("provider", "repository_owner_or_group", "repository_name")`);
    }

}
