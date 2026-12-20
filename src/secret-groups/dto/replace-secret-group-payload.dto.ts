import {
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class ReplaceSecretGroupPayloadDto {
  @IsObject()
  data!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  description?: string | null;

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
}
