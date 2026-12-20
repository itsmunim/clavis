import { ArrayMinSize, IsArray, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateApiClientDto {
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  name!: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  scopes!: string[];

  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  tenants!: string[];
}
