import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In, QueryDeepPartialEntity } from 'typeorm';
import { GitDestinationEntity } from './entities/git-destination.entity.js';

@Injectable()
export class GitDestinationRepository {
  constructor(private readonly dataSource: DataSource) {}

  private repo(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(GitDestinationEntity);
  }

  findById(id: string): Promise<GitDestinationEntity | null> {
    return this.repo().findOne({ where: { id } });
  }

  findByIdForTenant(id: string, tenantId: string): Promise<GitDestinationEntity | null> {
    return this.repo().findOne({ where: { id, tenantId } });
  }

  listForTenant(tenantId: string): Promise<GitDestinationEntity[]> {
    return this.repo().find({ where: { tenantId }, order: { createdAt: 'ASC' } });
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

  findActiveForTenant(tenantId: string): Promise<GitDestinationEntity[]> {
    return this.repo().find({
      where: { tenantId, status:  In(['ACTIVE', 'ERROR']) },
      order: { createdAt: 'ASC' },
    });
  }
}
