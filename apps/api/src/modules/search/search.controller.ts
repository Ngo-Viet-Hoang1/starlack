import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthUser } from '../access-token/access-token.service.js';
import {
  searchMessagesQuerySchema,
  type SearchMessagesQuery,
} from './search.schemas.js';
import { SearchService } from './search.service.js';
import type { SearchMessagesPage } from './search.types.js';

@ApiTags('search')
@ApiBearerAuth()
@Controller('search')
@UseGuards(JwtAuthGuard)
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  @ApiOperation({ summary: 'Search messages inside channels the user belongs to' })
  search(
    @CurrentUser() user: AuthUser,
    @Query({ schema: searchMessagesQuerySchema }) query: SearchMessagesQuery,
  ): Promise<SearchMessagesPage> {
    return this.searchService.search(user.id, query);
  }
}
