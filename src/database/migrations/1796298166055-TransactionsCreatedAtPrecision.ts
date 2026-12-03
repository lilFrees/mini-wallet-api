import { MigrationInterface, QueryRunner } from 'typeorm';

export class TransactionsCreatedAtPrecision1796298166055 implements MigrationInterface {
  name = 'TransactionsCreatedAtPrecision1796298166055';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_f479031c517e46201b70da977b"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_232ac97a23e06533e578e04151"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ALTER COLUMN "created_at" TYPE TIMESTAMP(3) WITH TIME ZONE`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_232ac97a23e06533e578e04151" ON "transactions"  ("to_wallet_id", "created_at") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_f479031c517e46201b70da977b" ON "transactions"  ("from_wallet_id", "created_at") `,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_f479031c517e46201b70da977b"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_232ac97a23e06533e578e04151"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ALTER COLUMN "created_at" TYPE TIMESTAMP(6) WITH TIME ZONE`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_232ac97a23e06533e578e04151" ON "transactions" USING btree ("created_at", "to_wallet_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_f479031c517e46201b70da977b" ON "transactions" USING btree ("created_at", "from_wallet_id") `,
    );
  }
}
