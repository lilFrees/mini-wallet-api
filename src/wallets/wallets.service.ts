import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { Transaction } from '../transactions/entities/transaction.entity';
import { TransactionType } from '../transactions/transaction.enums';
import { Wallet } from './entities/wallet.entity';
import { TransferDto } from './dto/transfer.dto';
import { createHash } from 'crypto';
import { IdempotencyKey } from '../idempotency/idempotency-key.entity';

@Injectable()
export class WalletsService {
  constructor(
    @InjectRepository(Wallet) private repo: Repository<Wallet>,
    private dataSource: DataSource,
  ) {}

  async findByUserId(userId: string) {
    const wallet = await this.repo.findOne({ where: { userId } });

    if (!wallet) throw new NotFoundException('Wallet not found');

    return wallet;
  }

  topup(userId: string, amount: number) {
    return this.dataSource.transaction(async (manager) => {
      const wallet = await manager.findOne(Wallet, { where: { userId } });

      if (!wallet) {
        throw new NotFoundException('Wallet not found');
      }

      await manager.increment(Wallet, { id: wallet.id }, 'balance', amount);

      const record = manager.create(Transaction, {
        fromWalletId: null,
        toWalletId: wallet.id,
        type: TransactionType.TOPUP,
        amount,
      });

      await manager.save(record);

      const updated = await manager.findOneByOrFail(Wallet, { id: wallet?.id });

      return { balance: updated.balance, transaction: record };
    });
  }

  transfer(userId: string, idempotencyKey: string, dto: TransferDto) {
    const recipientEmail = dto.recipientEmail.toLocaleLowerCase().trim();
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ recipientEmail, amount: dto.amount }))
      .digest('hex');

    return this.dataSource.transaction(async (manager) => {
      const claimed: unknown[] = await manager.query(
        `INSERT INTO idempotency_keys (user_id, key, request_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, key) DO NOTHING
         RETURNING key`,
        [userId, idempotencyKey, requestHash],
      );

      if (claimed.length === 0) {
        const existing = await manager.findOneByOrFail(IdempotencyKey, {
          userId,
          key: idempotencyKey,
        });

        if (existing.requestHash !== requestHash) {
          throw new UnprocessableEntityException(
            'Idempotency-Key was already used with a different request',
          );
        }
        return existing.response;
      }

      const result = await this.executeTransfer(
        manager,
        userId,
        recipientEmail,
        dto.amount,
      );

      await manager.update(
        IdempotencyKey,
        { userId, key: idempotencyKey },
        { response: result },
      );

      return result;
    });
  }

  private async executeTransfer(
    manager: EntityManager,
    userId: string,
    toEmail: string,
    amount: number,
  ) {
    const email = toEmail.toLowerCase().trim();

    const fromWallet = await manager.findOne(Wallet, { where: { userId } });
    const toWallet = await manager.findOne(Wallet, {
      where: { user: { email } },
    });

    if (!fromWallet) {
      throw new NotFoundException("Sender's Wallet not found");
    }

    if (!toWallet) {
      throw new NotFoundException("Recipient's wallet not found");
    }

    if (fromWallet.id === toWallet.id) {
      throw new BadRequestException('Cannot transfer to yourself');
    }

    const ids = [fromWallet.id, toWallet.id].sort();
    const locked: Wallet[] = [];

    for (const id of ids) {
      locked.push(
        await manager.findOneOrFail(Wallet, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        }),
      );
    }

    const sender = locked.find((w) => w.id === fromWallet.id)!;
    if (sender.balance < amount) {
      throw new BadRequestException('Insufficient funds');
    }

    await manager.increment(Wallet, { id: toWallet.id }, 'balance', amount);

    await manager.decrement(Wallet, { id: fromWallet.id }, 'balance', amount);

    const record = manager.create(Transaction, {
      fromWalletId: fromWallet.id,
      amount,
      toWalletId: toWallet.id,
      type: TransactionType.TRANSFER,
    });

    await manager.save(record);

    const updated = await manager.findOneByOrFail(Wallet, {
      id: fromWallet.id,
    });

    return { balance: updated.balance, transaction: record };
  }
}
