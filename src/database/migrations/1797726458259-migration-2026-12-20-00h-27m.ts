import type { MigrationInterface, QueryRunner } from "typeorm";

export class Migration2026122000h27m1797726458259 implements MigrationInterface {
    name = 'Migration2026122000h27m1797726458259'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "tenants" DROP CONSTRAINT "tenants_git_destination_id_fkey"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP CONSTRAINT "git_destinations_file_extension_check"`);
        await queryRunner.query(`CREATE TABLE "templates" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "name" text NOT NULL, "engine" text NOT NULL DEFAULT 'handlebars', "content" text NOT NULL, "description" text, "version" integer NOT NULL DEFAULT '1', "created_by" text, "updated_by" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "templates_name_unique" UNIQUE ("name"), CONSTRAINT "templates_version_check" CHECK (version >= 1), CONSTRAINT "templates_engine_check" CHECK (engine IN ('handlebars')), CONSTRAINT "PK_515948649ce0bbbe391de702ae5" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "templates_name_idx" ON "templates"  ("name") `);
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP COLUMN "file_extension"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" DROP COLUMN "output_template"`);
        await queryRunner.query(`ALTER TABLE "tenants" ADD "sync_file_extension" text NOT NULL DEFAULT 'yaml'`);
        await queryRunner.query(`ALTER TABLE "tenants" ADD "file_name" text`);
        await queryRunner.query(`ALTER TABLE "tenants" ADD "output_template_name" text`);
        await queryRunner.query(`ALTER TABLE "tenants" ADD "skip_templating" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "secret_groups" ADD "git_destination_id" uuid`);
        await queryRunner.query(`ALTER TABLE "secret_groups" ADD "sync_file_extension" text NOT NULL DEFAULT 'yaml'`);
        await queryRunner.query(`ALTER TABLE "secret_groups" ADD "file_name" text`);
        await queryRunner.query(`ALTER TABLE "secret_groups" ADD "output_template_name" text`);
        await queryRunner.query(`ALTER TABLE "secret_groups" ADD "skip_templating" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "tenants" ALTER COLUMN "sync_location" DROP NOT NULL`);
        await queryRunner.query(`ALTER TABLE "tenants" ALTER COLUMN "sync_location" DROP DEFAULT`);
        await queryRunner.query(`CREATE INDEX "tenants_output_template_idx" ON "tenants"  ("output_template_name") `);
        await queryRunner.query(`CREATE INDEX "secret_groups_output_template_idx" ON "secret_groups"  ("output_template_name") `);
        await queryRunner.query(`ALTER TABLE "tenants" ADD CONSTRAINT "tenants_sync_file_extension_check" CHECK (sync_file_extension IN ('json', 'yaml'))`);
        await queryRunner.query(`ALTER TABLE "secret_groups" ADD CONSTRAINT "secret_groups_sync_file_extension_check" CHECK (sync_file_extension IN ('json', 'yaml'))`);
        await queryRunner.query(`ALTER TABLE "tenants" ADD CONSTRAINT "syncable_git_destination_id_fkey" FOREIGN KEY ("git_destination_id") REFERENCES "git_destinations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "tenants" ADD CONSTRAINT "syncable_output_template_name_fkey" FOREIGN KEY ("output_template_name") REFERENCES "templates"("name") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "secret_groups" ADD CONSTRAINT "syncable_git_destination_id_fkey" FOREIGN KEY ("git_destination_id") REFERENCES "git_destinations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "secret_groups" ADD CONSTRAINT "syncable_output_template_name_fkey" FOREIGN KEY ("output_template_name") REFERENCES "templates"("name") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "secret_groups" DROP CONSTRAINT "syncable_output_template_name_fkey"`);
        await queryRunner.query(`ALTER TABLE "secret_groups" DROP CONSTRAINT "syncable_git_destination_id_fkey"`);
        await queryRunner.query(`ALTER TABLE "tenants" DROP CONSTRAINT "syncable_output_template_name_fkey"`);
        await queryRunner.query(`ALTER TABLE "tenants" DROP CONSTRAINT "syncable_git_destination_id_fkey"`);
        await queryRunner.query(`ALTER TABLE "secret_groups" DROP CONSTRAINT "secret_groups_sync_file_extension_check"`);
        await queryRunner.query(`ALTER TABLE "tenants" DROP CONSTRAINT "tenants_sync_file_extension_check"`);
        await queryRunner.query(`DROP INDEX "public"."secret_groups_output_template_idx"`);
        await queryRunner.query(`DROP INDEX "public"."tenants_output_template_idx"`);
        await queryRunner.query(`ALTER TABLE "tenants" ALTER COLUMN "sync_location" SET DEFAULT 'tenants/{{tenant.id}}'`);
        await queryRunner.query(`ALTER TABLE "tenants" ALTER COLUMN "sync_location" SET NOT NULL`);
        await queryRunner.query(`ALTER TABLE "secret_groups" DROP COLUMN "skip_templating"`);
        await queryRunner.query(`ALTER TABLE "secret_groups" DROP COLUMN "output_template_name"`);
        await queryRunner.query(`ALTER TABLE "secret_groups" DROP COLUMN "file_name"`);
        await queryRunner.query(`ALTER TABLE "secret_groups" DROP COLUMN "sync_file_extension"`);
        await queryRunner.query(`ALTER TABLE "secret_groups" DROP COLUMN "git_destination_id"`);
        await queryRunner.query(`ALTER TABLE "tenants" DROP COLUMN "skip_templating"`);
        await queryRunner.query(`ALTER TABLE "tenants" DROP COLUMN "output_template_name"`);
        await queryRunner.query(`ALTER TABLE "tenants" DROP COLUMN "file_name"`);
        await queryRunner.query(`ALTER TABLE "tenants" DROP COLUMN "sync_file_extension"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD "output_template" text`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD "file_extension" text NOT NULL DEFAULT 'yaml'`);
        await queryRunner.query(`DROP INDEX "public"."templates_name_idx"`);
        await queryRunner.query(`DROP TABLE "templates"`);
        await queryRunner.query(`ALTER TABLE "git_destinations" ADD CONSTRAINT "git_destinations_file_extension_check" CHECK ((file_extension = ANY (ARRAY['json'::text, 'yaml'::text])))`);
        await queryRunner.query(`ALTER TABLE "tenants" ADD CONSTRAINT "tenants_git_destination_id_fkey" FOREIGN KEY ("git_destination_id") REFERENCES "git_destinations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    }

}
