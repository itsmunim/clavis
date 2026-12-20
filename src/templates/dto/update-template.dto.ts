import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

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
