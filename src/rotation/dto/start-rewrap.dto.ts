import { IsBoolean, IsInt, IsOptional, Min } from 'class-validator';

export class StartRewrapDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  targetKekVersion?: number;

  @IsOptional()
  @IsBoolean()
  includeRetainedVersions?: boolean;
}
