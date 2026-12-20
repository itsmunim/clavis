import {
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateSecretGroupDto {
  @IsString()
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  description?: string | null;

  @IsObject()
  data!: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsString()
  syncLocation?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  fileName?: string;

  @IsOptional()
  @IsIn(['json', 'yaml'])
  syncFileExtension?: 'json' | 'yaml';

  @IsOptional()
  @IsString()
  @MaxLength(255)
  outputTemplate?: string;

  @IsOptional()
  @IsBoolean()
  skipTemplating?: boolean;
}
