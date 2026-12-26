import type { MigrationInterface, QueryRunner } from "typeorm";

export class HardDeleteAndDirectCommit1798305813435 implements MigrationInterface {
    name = 'HardDeleteAndDirectCommit1798305813435'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP CONSTRAINT "git_destinations_sync_mode_check"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP CONSTRAINT "git_destinations_deletion_policy_check"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP COLUMN "sync_mode"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP COLUMN "deletion_policy"`);
        await queryRunner.query(`ALTER TABLE "audit_events" DROP CONSTRAINT "audit_events_tenant_id_fkey"`);
        await queryRunner.query(`ALTER TABLE "outbox_events" ADD "destination_id" uuid`);
        await queryRunner.query(`UPDATE "outbox_events" e SET "destination_id" = t."git_destination_id" FROM "tenants" t WHERE e."tenant_id" = t."id"`);
        await queryRunner.query(`DELETE FROM "outbox_events" WHERE "destination_id" IS NULL`);
        await queryRunner.query(`ALTER TABLE "outbox_events" ALTER COLUMN "destination_id" SET NOT NULL`);
        await queryRunner.query(`ALTER TABLE "outbox_events" DROP CONSTRAINT "outbox_events_tenant_id_fkey"`);
        await queryRunner.query(`ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "git_destinations"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`CREATE INDEX "outbox_events_destination_status_idx" ON "outbox_events" ("destination_id", "status")`);
        await queryRunner.query(`ALTER TABLE "key_rotation_job_items" DROP CONSTRAINT "key_rotation_job_items_secret_group_id_fkey"`);
        await queryRunner.query(`ALTER TABLE "key_rotation_job_items" ADD CONSTRAINT "key_rotation_job_items_secret_group_id_fkey" FOREIGN KEY ("secret_group_id") REFERENCES "secret_groups"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "key_rotation_job_items" DROP CONSTRAINT "key_rotation_job_items_secret_group_id_fkey"`);
        await queryRunner.query(`ALTER TABLE "key_rotation_job_items" ADD CONSTRAINT "key_rotation_job_items_secret_group_id_fkey" FOREIGN KEY ("secret_group_id") REFERENCES "secret_groups"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`DROP INDEX "public"."outbox_events_destination_status_idx"`);
        await queryRunner.query(`ALTER TABLE "outbox_events" DROP CONSTRAINT "outbox_events_destination_id_fkey"`);
        await queryRunner.query(`DELETE FROM "outbox_events" e WHERE NOT EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = e."tenant_id")`);
        await queryRunner.query(`ALTER TABLE "outbox_events" DROP COLUMN "destination_id"`);
        await queryRunner.query(`ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`UPDATE "audit_events" SET "tenant_id" = NULL WHERE "tenant_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = "audit_events"."tenant_id")`);
        await queryRunner.query(`ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD "deletion_policy" text NOT NULL DEFAULT 'TOMBSTONE'`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD "sync_mode" text NOT NULL DEFAULT 'DIRECT_COMMIT'`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD CONSTRAINT "git_destinations_deletion_policy_check" CHECK (deletion_policy IN ('DELETE', 'TOMBSTONE'))`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD CONSTRAINT "git_destinations_sync_mode_check" CHECK (sync_mode IN ('DIRECT_COMMIT', 'PULL_REQUEST', 'MERGE_REQUEST'))`);
    }

}
