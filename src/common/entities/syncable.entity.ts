import {
  Column,
  ForeignKey,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { GitFileExtension } from '../../types/index.js';
import { GitDestinationEntity } from '../../git-destinations/entities/git-destination.entity.js';
import { TemplateEntity } from '../../templates/entities/template.entity.js';

export abstract class SyncableEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ForeignKey(() => GitDestinationEntity, 'id', {
    name: 'syncable_git_destination_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'uuid', name: 'git_destination_id', nullable: true })
  gitDestinationId!: string | null;

  @Column({ type: 'text', name: 'sync_location', nullable: true })
  syncLocation!: string | null;

  @Column({ type: 'text', name: 'sync_file_extension', default: 'yaml' })
  syncFileExtension!: GitFileExtension;

  @Column({ type: 'text', name: 'file_name', nullable: true })
  fileName!: string | null;

  @ForeignKey(() => TemplateEntity, 'name', {
    name: 'syncable_output_template_name_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'text', name: 'output_template_name', nullable: true })
  outputTemplateName!: string | null;

  @Column({ type: 'boolean', name: 'skip_templating', default: false })
  skipTemplating!: boolean;

  @Column({ type: 'jsonb', default: {} })
  metadata!: Record<string, unknown>;

  @Column({ type: 'text', name: 'last_published_path', nullable: true })
  lastPublishedPath!: string | null;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'updated_at', default: () => 'now()' })
  updatedAt!: Date;
}
