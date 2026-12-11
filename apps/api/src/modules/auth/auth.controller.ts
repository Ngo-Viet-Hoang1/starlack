import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { type AuthUser } from '../access-token/access-token.service.js';
import {
  type LoginInput,
  type RegisterInput,
  loginSchema,
  registerSchema,
} from './auth.schemas.js';
import { AuthResult, PublicUser } from './auth.types.js';
import { LoginCommand } from './commands/login.command.js';
import { RegisterCommand } from './commands/register.command.js';
import { MeQuery } from './queries/me.query.js';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Post('register')
  @ApiOperation({ summary: 'Register a new account' })
  register(
    @Body({ schema: registerSchema }) input: RegisterInput,
  ): Promise<AuthResult> {
    return this.commandBus.execute(new RegisterCommand(input));
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Exchange credentials for an access token' })
  login(@Body({ schema: loginSchema }) input: LoginInput): Promise<AuthResult> {
    return this.commandBus.execute(new LoginCommand(input));
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Return the authenticated user' })
  me(@CurrentUser() user: AuthUser): Promise<PublicUser> {
    return this.queryBus.execute(new MeQuery(user.id));
  }
}
