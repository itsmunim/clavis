import { IsArray, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateApiClientDto {
  @IsString()
  @MinLength(3)
  @MaxLength(128)
  clientId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  name!: string;

  @IsArray()
  @IsString({ each: true })
  @MinLength(1)
  scopes!: string[];

  @IsArray()
  @IsString({ each: true })
  @MinLength(1)
  tenants!: string[];
}

export class UpdateApiClientDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  name?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MinLength(1)
  scopes?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MinLength(1)
  tenants?: string[];

  @IsOptional()
  @IsIn(['ACTIVE', 'DISABLED'])
  status?: 'ACTIVE' | 'DISABLED';

  @IsOptional()
  rotateSecret?: boolean;
}
