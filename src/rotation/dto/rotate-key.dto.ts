import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class RotateKeyDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  reason?: string;

  @IsOptional()
  @IsBoolean()
  autoRewrap?: boolean;
}
