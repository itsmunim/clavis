import { DataSource, EntityManager, QueryDeepPartialEntity } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { SecretGroupEntity } from './entities/secret-group.entity.js';

@Injectable()
export class SecretGroupsRepository {
  constructor(private readonly dataSource: DataSource) {}

  private repo(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(SecretGroupEntity);
  }

  async findActiveById(
    tenantId: string,
    id: string,
    manager?: EntityManager,
  ): Promise<SecretGroupEntity | null> {
    return this.repo(manager).findOne({ where: { id, tenantId, status: 'ACTIVE' } });
  }

  async findActiveByIdForUpdate(
    tenantId: string,
    id: string,
    manager: EntityManager,
  ): Promise<SecretGroupEntity | null> {
    return this.repo(manager)
      .createQueryBuilder('sg')
      .setLock('pessimistic_write')
      .where('sg.id = :id', { id })
      .andWhere('sg.tenantId = :tenantId', { tenantId })
      .andWhere('sg.status = :status', { status: 'ACTIVE' })
      .getOne();
  }

  async findByName(
    tenantId: string,
    name: string,
    manager?: EntityManager,
  ): Promise<SecretGroupEntity | null> {
    return this.repo(manager).findOne({ where: { tenantId, name } });
  }

  async insert(group: SecretGroupEntity, manager: EntityManager): Promise<void> {
    await this.repo(manager).insert(group as unknown as QueryDeepPartialEntity<SecretGroupEntity>);
  }

  async list(
    tenantId: string,
    input: { limit: number; offset: number; tag?: string },
  ): Promise<{ items: SecretGroupEntity[]; total: number }> {
    const qb = this.repo()
      .createQueryBuilder('sg')
      .where('sg.tenantId = :tenantId', { tenantId })
      .andWhere('sg.status = :status', { status: 'ACTIVE' });

    if (input.tag) {
      qb.andWhere('sg.tags @> CAST(:tagJson AS jsonb)', {
        tagJson: JSON.stringify([input.tag]),
      });
    }

    const [items, total] = await qb
      .orderBy('sg.createdAt', 'DESC')
      .addOrderBy('sg.id', 'ASC')
      .limit(input.limit)
      .offset(input.offset)
      .getManyAndCount();
    return { items, total };
  }

  async updatePayload(
    input: {
      tenantId: string;
      id: string;
      expectedRowVersion: number;
      changes: Partial<SecretGroupEntity>;
    },
    manager: EntityManager,
  ): Promise<number> {
    const result = await this.repo(manager).update(
      {
        id: input.id,
        tenantId: input.tenantId,
        rowVersion: input.expectedRowVersion,
        status: 'ACTIVE',
      },
      input.changes as unknown as QueryDeepPartialEntity<SecretGroupEntity>,
    );
    return result.affected ?? 0;
  }

  async updateMetadata(
    input: {
      tenantId: string;
      id: string;
      expectedRowVersion: number;
      changes: Partial<SecretGroupEntity>;
    },
    manager: EntityManager,
  ): Promise<number> {
    const result = await this.repo(manager).update(
      {
        id: input.id,
        tenantId: input.tenantId,
        rowVersion: input.expectedRowVersion,
        status: 'ACTIVE',
      },
      input.changes as unknown as QueryDeepPartialEntity<SecretGroupEntity>,
    );
    return result.affected ?? 0;
  }

  async hardDelete(
    input: { tenantId: string; id: string },
    manager: EntityManager,
  ): Promise<number> {
    const result = await this.repo(manager).delete({
      id: input.id,
      tenantId: input.tenantId,
      status: 'ACTIVE',
    });
    return result.affected ?? 0;
  }
}
