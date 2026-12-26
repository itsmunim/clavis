import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateGitDestinationDto {
  @IsIn(['GITHUB', 'GITLAB'])
  provider!: 'GITHUB' | 'GITLAB';

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  displayName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  repositoryOwnerOrGroup!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  repositoryName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  repositoryId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  apiBaseUrl?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  branch?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  basePath?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  accessToken!: string;
}
