import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class UpdateTenantDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  syncLocation?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  fileName?: string | null;

  @IsOptional()
  @IsIn(['json', 'yaml'])
  syncFileExtension?: 'json' | 'yaml';

  @IsOptional()
  @IsString()
  @MaxLength(255)
  outputTemplate?: string | null;

  @IsOptional()
  @IsBoolean()
  skipTemplating?: boolean;

  @IsOptional()
  @IsUUID()
  gitDestinationId?: string | null;

  @IsOptional()
  @IsIn(['ACTIVE', 'SUSPENDED'])
  status?: 'ACTIVE' | 'SUSPENDED';
}
