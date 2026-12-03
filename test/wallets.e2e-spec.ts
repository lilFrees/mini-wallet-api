import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';

jest.setTimeout(30_000);

describe('Wallet (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
    server = app.getHttpServer();
    dataSource = app.get(DataSource);

    if (!String(dataSource.options.database).endsWith('_test')) {
      throw new Error('Refusing to run e2e tests against a non-test database');
    }

    await dataSource.runMigrations();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "transactions", "wallets", "users" CASCADE',
    );
  });

  async function createUser(email: string, topupAmount = 0) {
    const res = await request(server)
      .post('/auth/signup')
      .send({ email, name: 'Test', password: 'password123' })
      .expect(201);

    const token = (res.body as { access: string }).access;

    if (topupAmount > 0) {
      await request(server)
        .post('/wallet/topup')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', crypto.randomUUID())
        .send({ amount: topupAmount })
        .expect(201);
    }

    return token;
  }

  async function getBalance(token: string) {
    const res = await request(server)
      .get('/wallet')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    return (res.body as { balance: number }).balance;
  }

  function transfer(
    token: string,
    recipientEmail: string,
    amount: number,
    idempotencyKey: string = randomUUID(),
  ) {
    return request(server)
      .post('/wallet/transfer')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ recipientEmail, amount });
  }

  it('moves money from sender to recipient', async () => {
    const alice = await createUser('alice@test.com', 5_000);
    const bob = await createUser('bob@test.com');

    await transfer(alice, 'bob@test.com', 2_000, crypto.randomUUID()).expect(
      201,
    );

    expect(await getBalance(alice)).toBe(3_000);
    expect(await getBalance(bob)).toBe(2_000);
  });

  it('rejects a transfer larger than the balance', async () => {
    const miles = await createUser('miles@test.com', 10_000);
    const gwen = await createUser('gwen@test.com');

    await transfer(miles, 'gwen@test.com', 15_000).expect(400);
    expect(await getBalance(miles)).toBe(10_000);
    expect(await getBalance(gwen)).toBe(0);
  });

  it('rejects a transfer to yourself', async () => {
    const me = await createUser('myself@test.com', 150);

    await transfer(me, 'myself@test.com', 10).expect(400);
    expect(await getBalance(me)).toBe(150);
  });

  it('returns 404 for an unkown recipient', async () => {
    const alice = await createUser('alice@test.com', 1_000);
    await transfer(alice, 'gwen@test.com', 100).expect(404);
  });

  it('handles 50 parallel transfers from one wallet without overdrawing', async () => {
    const alice = await createUser('alice@test.com', 10_000);
    const bob = await createUser('bob@test.com');

    const responses = await Promise.all(
      Array.from({ length: 50 }, () => transfer(alice, 'bob@test.com', 1_000)),
    );
    const statuses = responses.map((r) => r.status);
    const count = (status: number) =>
      statuses.filter((s) => s === status).length;

    expect(count(201)).toBe(10);
    expect(count(400)).toBe(40);

    expect(await getBalance(alice)).toBe(0);
    expect(await getBalance(bob)).toBe(10_000);

    const [{ n }] = await dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM transactions WHERE type = 'transfer'`,
    );
    expect(n).toBe(10);
  });

  it('handlers transfers in opposite direction without deadlocking', async () => {
    const alice = await createUser('alice@test.com', 50_000);
    const bob = await createUser('bob@test.com', 50_000);

    const responses = await Promise.all(
      Array.from({ length: 50 }, async (_, i) =>
        i % 2 === 0
          ? transfer(alice, 'bob@test.com', 100)
          : transfer(bob, 'alice@test.com', 100),
      ),
    );

    expect(responses.every((r) => r.status === 201)).toBe(true);

    expect((await getBalance(alice)) + (await getBalance(bob))).toBe(100_000);
  });

  it('requests fail if there is no idempotency key', async () => {
    const alice = await createUser('alice@gmail.com', 200);
    await createUser('bob@mail.com');

    await request(server)
      .post('/wallet/transfer')
      .set('Authorization', `Bearer ${alice}`)
      .send({ recipientEmail: 'bob@mail.com', amount: 150 })
      .expect(400);

    expect(await getBalance(alice)).toBe(200);
  });

  it("idempotency keys caches the responses and doesn't transfer twice", async () => {
    const alice = await createUser('alice@gmail.com');
    const bob = await createUser('bob@gmail.com', 200);

    const key = randomUUID();

    const req1 = await transfer(bob, 'alice@gmail.com', 200, key).expect(201);
    const req2 = await transfer(bob, 'alice@gmail.com', 200, key).expect(201);

    expect(req1.body).toEqual(req2.body);

    expect(await getBalance(alice)).toBe(200);
    expect(await getBalance(bob)).toBe(0);
  });

  it('same idempotency keys work with 2 different users', async () => {
    const alice = await createUser('alice@gmail.com', 200);
    const bob = await createUser('bob@gmail.com', 400);

    const key = randomUUID();

    await request(server)
      .post('/wallet/topup')
      .send({ amount: 200 })
      .set('Authorization', `Bearer ${alice}`)
      .set('Idempotency-Key', key)
      .expect(201);

    await request(server)
      .post('/wallet/topup')
      .send({ amount: 200 })
      .set('Authorization', `Bearer ${bob}`)
      .set('Idempotency-Key', key)
      .expect(201);
  });

  it('failed requests can reuse the same idempotency key', async () => {
    const alice = await createUser('alice@gmail.com', 20);
    await createUser('bob@gmail.com', 100);

    const key = randomUUID();

    await transfer(alice, 'bob@gmail.com', 100, key).expect(400);

    await transfer(alice, 'bob@gmail.com', 20, key).expect(201);
  });

  it('rejects an Idempotency-Key that is not a uuid', async () => {
    const alice = await createUser('alice@gmail.com', 200);
    await createUser('bob@gmail.com');

    await transfer(alice, 'bob@gmail.com', 150, 'not-a-uuid').expect(400);
  });

  it('pages through history without gaps or duplicates', async () => {
    const alice = await createUser('alice@gmail.com');
    await Promise.all(
      Array.from({ length: 25 }, () =>
        request(server)
          .post('/wallets/topup')
          .set('Authorization', `Bearer ${alice}`)
          .set('Idempotency-Key', randomUUID())
          .send({ amount: 20 })
          .expect(201),
      ),
    );

    const seen: string[] = [];
    const pageSizes: number[] = [];
    let cursor: string | null = null;

    do {
      const res = await request(server)
        .get('/transactions')
        .set('Authorization', `Bearer ${alice}`)
        .query(cursor ? { limit: 10, cursor } : { limit: 10 })
        .expect(200);
      const body = res.body as {
        items: { id: string }[];
        nextCursor: string | null;
      };
      pageSizes.push(body.items.length);
      seen.push(...body.items.map((t) => t.id));
      cursor = body.nextCursor;
    } while (cursor);

    expect(pageSizes).toEqual([10, 10, 5]);
    expect(new Set(seen).size).toBe(25);
  });
});
