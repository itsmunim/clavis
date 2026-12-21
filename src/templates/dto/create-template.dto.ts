import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateTemplateDto {
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name!: string;

  @IsIn(['handlebars'])
  engine?: 'handlebars';

  @IsIn(['json', 'yaml'])
  format!: 'json' | 'yaml';

  @IsString()
  @MinLength(1)
  @MaxLength(65536)
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  description?: string | null;
}

export class UpdateTemplateDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(65536)
  content?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  description?: string | null;
}
