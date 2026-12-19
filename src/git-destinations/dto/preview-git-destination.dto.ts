import { IsUUID } from 'class-validator';

export class PreviewGitDestinationDto {
  @IsUUID()
  tenantId!: string;

  @IsUUID()
  secretGroupId!: string;
}
