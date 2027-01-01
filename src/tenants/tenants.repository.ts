import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, QueryDeepPartialEntity } from 'typeorm';
import { TenantEntity } from './entities/tenant.entity.js';

@Injectable()
export class TenantsRepository {
  constructor(private readonly dataSource: DataSource) {}

  private repo(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(TenantEntity);
  }

  async findById(id: string, manager?: EntityManager): Promise<TenantEntity | null> {
    return this.repo(manager).findOne({ where: { id } });
  }

  async findByIdForUpdate(id: string, manager: EntityManager): Promise<TenantEntity | null> {
    return this.repo(manager)
      .createQueryBuilder('tenant')
      .setLock('pessimistic_write')
      .where('tenant.id = :id', { id })
      .getOne();
  }

  async delete(id: string, manager: EntityManager): Promise<void> {
    await this.repo(manager).delete({ id });
  }

  async findByName(name: string, manager?: EntityManager): Promise<TenantEntity | null> {
    return this.repo(manager).findOne({ where: { name } });
  }

  async insert(tenant: TenantEntity, manager: EntityManager): Promise<void> {
    await this.repo(manager).insert(tenant as unknown as QueryDeepPartialEntity<TenantEntity>);
  }

  async update(
    id: string,
    changes: Partial<
      Pick<
        TenantEntity,
        | 'name'
        | 'status'
        | 'metadata'
        | 'syncLocation'
        | 'fileName'
        | 'syncFileExtension'
        | 'outputTemplateName'
        | 'skipTemplating'
        | 'gitDestinationId'
        | 'updatedAt'
      >
    >,
    manager: EntityManager,
  ): Promise<void> {
    await this.repo(manager).update(
      { id },
      changes as unknown as QueryDeepPartialEntity<TenantEntity>,
    );
  }
}
