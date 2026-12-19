import { IsObject, IsOptional, IsString, IsUUID } from 'class-validator';

export class CreateTenantDto {
  @IsString()
  name!: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  syncLocation?: string;

  @IsOptional()
  @IsUUID()
  gitDestinationId?: string;
}
