import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { TenantKeyVersionEntity } from './entities/tenant-key-version.entity.js';

@Injectable()
export class TenantKeyVersionRepository {
  constructor(private readonly dataSource: DataSource) {}

  private repo(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(TenantKeyVersionEntity);
  }

  async insert(record: TenantKeyVersionEntity, manager: EntityManager): Promise<void> {
    await this.repo(manager).insert(record);
  }

  async findByTenantAndVersion(
    tenantId: string,
    version: number,
    manager?: EntityManager,
  ): Promise<TenantKeyVersionEntity | null> {
    return this.repo(manager).findOne({ where: { tenantId, version } });
  }

  async listByTenant(tenantId: string, manager?: EntityManager): Promise<TenantKeyVersionEntity[]> {
    return this.repo(manager).find({
      where: { tenantId },
      order: { version: 'DESC' },
    });
  }
}
