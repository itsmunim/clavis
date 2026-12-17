import { IsIn, IsObject, IsOptional, IsString } from 'class-validator';

export class RenderKubernetesSecretDto {
  @IsObject()
  tenant!: Record<string, unknown>;

  @IsObject()
  secretGroup!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  namespace?: string;

  @IsOptional()
  @IsString()
  type?: string;

  @IsOptional()
  @IsIn(['json', 'yaml'])
  format?: 'json' | 'yaml';
}
