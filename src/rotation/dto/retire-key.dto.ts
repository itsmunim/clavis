import { IsBoolean } from 'class-validator';

export class RetireKeyDto {
  @IsBoolean()
  confirm!: boolean;
}
