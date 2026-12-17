import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'clavis:is-public';

export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);
