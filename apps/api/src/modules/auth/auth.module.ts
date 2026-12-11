import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthTokenService } from './auth-token.service.js';
import { LoginHandler } from './commands/login.command.js';
import { RegisterHandler } from './commands/register.command.js';
import { MeHandler } from './queries/me.query.js';

@Module({
  controllers: [AuthController],
  providers: [RegisterHandler, LoginHandler, MeHandler, AuthTokenService],
})
export class AuthModule {}
