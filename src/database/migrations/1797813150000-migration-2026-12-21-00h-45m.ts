import type { MigrationInterface, QueryRunner } from "typeorm";

export class Migration2026122100h45m1797813150000 implements MigrationInterface {
    name = 'Migration2026122100h45m1797813150000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
          CREATE TABLE git_destination_batches (
            destination_id uuid PRIMARY KEY REFERENCES git_destinations(id) ON DELETE CASCADE,
            flush_at timestamptz NOT NULL,
            status text NOT NULL DEFAULT 'PENDING'
              CHECK (status IN ('PENDING', 'FLUSHING')),
            locked_by text,
            locked_until timestamptz,
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `);
        await queryRunner.query(
          `CREATE INDEX git_destination_batches_flush_idx ON git_destination_batches (status, flush_at)`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE IF EXISTS git_destination_batches`);
    }
}
