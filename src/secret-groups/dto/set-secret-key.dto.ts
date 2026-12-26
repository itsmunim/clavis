import { IsString } from 'class-validator';

export class SetSecretKeyDto {
  @IsString()
  value!: string;
}
