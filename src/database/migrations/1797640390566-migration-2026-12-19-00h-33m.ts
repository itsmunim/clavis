import type { MigrationInterface, QueryRunner } from "typeorm";

export class Migration2026121900h33m1797640390566 implements MigrationInterface {
    name = 'Migration2026121900h33m1797640390566'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP CONSTRAINT "git_destinations_tenant_id_fkey"`);
        await queryRunner.query(`DROP INDEX "public"."git_destinations_tenant_idx"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP COLUMN "tenant_id"`);
        await queryRunner.query(`ALTER TABLE "tenants" ADD "git_destination_id" uuid`);
        await queryRunner.query(`CREATE INDEX "git_destinations_created_idx" ON "git_destinations"  ("created_at") `);
        await queryRunner.query(`CREATE INDEX "tenants_git_destination_idx" ON "tenants"  ("git_destination_id") `);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD CONSTRAINT "git_destinations_repository_unique" UNIQUE ("provider", "repository_owner_or_group", "repository_name")`);
        await queryRunner.query(`ALTER TABLE "tenants" ADD CONSTRAINT "tenants_git_destination_id_fkey" FOREIGN KEY ("git_destination_id") REFERENCES "git_destinations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "tenants" DROP CONSTRAINT "tenants_git_destination_id_fkey"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP CONSTRAINT "git_destinations_repository_unique"`);
        await queryRunner.query(`DROP INDEX "public"."tenants_git_destination_idx"`);
        await queryRunner.query(`DROP INDEX "public"."git_destinations_created_idx"`);
        await queryRunner.query(`ALTER TABLE "tenants" DROP COLUMN "git_destination_id"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD "tenant_id" uuid NOT NULL`);
        await queryRunner.query(`CREATE INDEX "git_destinations_tenant_idx" ON "git_destinations" USING btree ("tenant_id", "created_at") `);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD CONSTRAINT "git_destinations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    }

}
