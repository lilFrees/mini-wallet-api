import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Transaction } from './entities/transaction.entity';
import { Wallet } from '../wallets/entities/wallet.entity';
import { Repository } from 'typeorm';
import { decodeCursor, encodeCursor } from './cursor';

@Injectable()
export class TransactionsService {
  constructor(
    @InjectRepository(Transaction)
    private transactions: Repository<Transaction>,
    @InjectRepository(Wallet) private wallets: Repository<Wallet>,
  ) {}

  async list(userId: string, limit: number, rawCursor?: string) {
    const wallet = await this.wallets.findOneBy({ userId });
    if (!wallet) {
      throw new NotFoundException('Wallet not found');
    }

    const qb = this.transactions
      .createQueryBuilder('t')
      .where('(t.fromWalletId = :walletId OR t.toWalletId = :walletId)', {
        walletId: wallet.id,
      })
      .orderBy('t.createdAt', 'DESC')
      .addOrderBy('t.id', 'DESC')
      .limit(limit + 1);

    if (rawCursor) {
      const cursor = decodeCursor(rawCursor);

      qb.andWhere('(t.createdAt, t.id) < (:createdAt, :id)', cursor);
    }

    const rows = await qb.getMany();
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;

    return {
      items,
      nextCursor: hasMore ? encodeCursor(items[items.length - 1]) : null,
    };
  }

  async getTransaction(userId: string, transactionId: string) {
    const wallet = await this.wallets.findOneBy({ userId });
    if (!wallet) {
      throw new NotFoundException('Wallet not found');
    }

    const qb = this.transactions
      .createQueryBuilder('t')
      .where('t.id = :transactionId', { transactionId })
      .andWhere('(t.toWalletId = :walletId OR t.fromWalletId = :walletId))', {
        walletId: wallet.id,
      });

    const transaction = await qb.getOne();
    if (!transaction) {
      throw new NotFoundException('Transaction not found');
    }

    return transaction;
  }
}
