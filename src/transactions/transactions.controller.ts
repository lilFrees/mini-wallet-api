import {
  BadRequestException,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TransactionsService } from './transactions.service';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import { type Request } from 'express';

@Controller('transactions')
@UseGuards(JwtAuthGuard)
export class TransactionsController {
  constructor(private transactionsService: TransactionsService) {}

  @Get()
  list(
    @Req() req: Request,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('cursor') cursor?: string,
  ) {
    if (limit < 1 || limit > 100) {
      throw new BadRequestException('limit must be between 1 and 100');
    }

    const user = req.user as { id: string };
    return this.transactionsService.list(user.id, limit, cursor);
  }

  @Get('/:id')
  getTransaction(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    const user = req.user as { id: string };
    return this.transactionsService.getTransaction(user.id, id);
  }
}
