import { IsBoolean } from 'class-validator';

export class RotatePlatformRootKeyDto {
  @IsBoolean()
  confirm!: boolean;
}
