import {
  Check,
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type { TemplateEngine, TemplateFormat } from '../../types/index.js';

@Entity({ name: 'templates' })
@Unique('templates_name_unique', ['name'])
@Index('templates_name_idx', ['name'])
@Check("templates_engine_check", "engine IN ('handlebars')")
@Check("templates_format_check", "format IN ('json', 'yaml')")
@Check('templates_version_check', 'version >= 1')
export class TemplateEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', default: 'handlebars' })
  engine!: TemplateEngine;

  @Column({ type: 'text', default: 'json' })
  format!: TemplateFormat;

  @Column({ type: 'text' })
  content!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'int', default: 1 })
  version!: number;

  @Column({ type: 'text', name: 'created_by', nullable: true })
  createdBy!: string | null;

  @Column({ type: 'text', name: 'updated_by', nullable: true })
  updatedBy!: string | null;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'updated_at', default: () => 'now()' })
  updatedAt!: Date;
}
