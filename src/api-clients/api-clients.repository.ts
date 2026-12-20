import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, Repository } from 'typeorm';
import type { ApiClientRow } from '../types/index.js';
import { ApiClientEntity } from './entities/api-client.entity.js';

@Injectable()
export class ApiClientsRepository {
  constructor(private readonly dataSource: DataSource) {}

  private repo(manager?: EntityManager): Repository<ApiClientEntity> {
    return (manager ?? this.dataSource.manager).getRepository(ApiClientEntity);
  }

  async findByClientId(clientId: string, manager?: EntityManager): Promise<ApiClientEntity | null> {
    return this.repo(manager).findOne({ where: { clientId } });
  }

  async list(input: { limit: number; offset: number }): Promise<{
    items: ApiClientEntity[];
    total: number;
  }> {
    const [items, total] = await this.repo()
      .createQueryBuilder('client')
      .orderBy('client.createdAt', 'DESC')
      .addOrderBy('client.clientId', 'ASC')
      .limit(input.limit)
      .offset(input.offset)
      .getManyAndCount();
    return { items, total };
  }

  async insert(entity: ApiClientEntity, manager?: EntityManager): Promise<void> {
    await this.repo(manager).insert(entity);
  }

  async update(
    clientId: string,
    changes: Partial<ApiClientEntity>,
    manager?: EntityManager,
  ): Promise<void> {
    await this.repo(manager).update({ clientId }, changes);
  }

  async delete(clientId: string, manager?: EntityManager): Promise<void> {
    await this.repo(manager).delete({ clientId });
  }

  toRow(entity: ApiClientEntity): ApiClientRow {
    return {
      id: entity.id,
      client_id: entity.clientId,
      name: entity.name,
      client_secret_hash: entity.clientSecretHash,
      scopes: entity.scopes,
      tenants: entity.tenants,
      status: entity.status,
      created_by: entity.createdBy,
      created_at: entity.createdAt,
      updated_at: entity.updatedAt,
    };
  }
}
