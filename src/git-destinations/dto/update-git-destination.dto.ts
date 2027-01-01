import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class UpdateGitDestinationDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  displayName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  repositoryOwnerOrGroup?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  repositoryName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  repositoryId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  apiBaseUrl?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  branch?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  basePath?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  accessToken?: string;

  @IsOptional()
  @IsIn(['ACTIVE', 'PAUSED'])
  status?: 'ACTIVE' | 'PAUSED';
}
