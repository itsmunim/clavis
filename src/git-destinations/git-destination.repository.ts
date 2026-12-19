import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, QueryDeepPartialEntity } from 'typeorm';
import { GitDestinationEntity } from './entities/git-destination.entity.js';
import { TenantEntity } from '../tenants/entities/tenant.entity.js';

@Injectable()
export class GitDestinationRepository {
  constructor(private readonly dataSource: DataSource) {}

  private repo(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(GitDestinationEntity);
  }

  findById(id: string, manager?: EntityManager): Promise<GitDestinationEntity | null> {
    return this.repo(manager).findOne({ where: { id } });
  }

  list(): Promise<GitDestinationEntity[]> {
    return this.repo().find({ order: { createdAt: 'ASC' } });
  }

  listTenantsForDestination(destinationId: string): Promise<TenantEntity[]> {
    return this.dataSource
      .getRepository(TenantEntity)
      .find({ where: { gitDestinationId: destinationId }, order: { createdAt: 'ASC' } });
  }

  insert(entity: GitDestinationEntity, manager?: EntityManager): Promise<void> {
    return this.repo(manager)
      .insert(entity as unknown as QueryDeepPartialEntity<GitDestinationEntity>)
      .then(() => undefined);
  }

  async update(
    id: string,
    partial: Partial<GitDestinationEntity>,
    manager?: EntityManager,
  ): Promise<void> {
    await this.repo(manager).update(
      { id },
      partial as QueryDeepPartialEntity<GitDestinationEntity>,
    );
  }

  async delete(id: string, manager?: EntityManager): Promise<void> {
    await this.repo(manager).delete({ id });
  }

  async findActiveForTenant(tenantId: string): Promise<GitDestinationEntity[]> {
    return this.dataSource
      .getRepository(GitDestinationEntity)
      .createQueryBuilder('destination')
      .innerJoin(TenantEntity, 'tenant', 'tenant.git_destination_id = destination.id')
      .where('tenant.id = :tenantId AND destination.status IN (:...statuses)', {
        tenantId,
        statuses: ['ACTIVE', 'ERROR'],
      })
      .orderBy('destination.createdAt', 'ASC')
      .getMany();
  }
}
