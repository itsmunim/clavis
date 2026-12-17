import { IsUUID } from 'class-validator';

export class PreviewGitDestinationDto {
  @IsUUID()
  secretGroupId!: string;
}
