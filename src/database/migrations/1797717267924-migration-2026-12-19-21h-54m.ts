import type { MigrationInterface, QueryRunner } from "typeorm";

export class Migration2026121921h54m1797717267924 implements MigrationInterface {
    name = 'Migration2026121921h54m1797717267924'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "outbox_events" ADD "depends_on_event_id" uuid`);
        await queryRunner.query(`ALTER TABLE "key_rotation_jobs" ADD "tenant_projection_event_id" uuid`);
        await queryRunner.query(`CREATE INDEX "outbox_events_depends_on_event_idx" ON "outbox_events"  ("depends_on_event_id") `);
        await queryRunner.query(`CREATE INDEX "key_rotation_jobs_tenant_projection_event_idx" ON "key_rotation_jobs"  ("tenant_projection_event_id") `);
        await queryRunner.query(`ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_depends_on_event_id_fkey" FOREIGN KEY ("depends_on_event_id") REFERENCES "outbox_events"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "key_rotation_jobs" ADD CONSTRAINT "key_rotation_jobs_tenant_projection_event_id_fkey" FOREIGN KEY ("tenant_projection_event_id") REFERENCES "outbox_events"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "key_rotation_jobs" DROP CONSTRAINT "key_rotation_jobs_tenant_projection_event_id_fkey"`);
        await queryRunner.query(`ALTER TABLE "outbox_events" DROP CONSTRAINT "outbox_events_depends_on_event_id_fkey"`);
        await queryRunner.query(`DROP INDEX "public"."key_rotation_jobs_tenant_projection_event_idx"`);
        await queryRunner.query(`DROP INDEX "public"."outbox_events_depends_on_event_idx"`);
        await queryRunner.query(`ALTER TABLE "key_rotation_jobs" DROP COLUMN "tenant_projection_event_id"`);
        await queryRunner.query(`ALTER TABLE "outbox_events" DROP COLUMN "depends_on_event_id"`);
    }

}
