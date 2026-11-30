import type { INestApplication } from '@nestjs/common';
import {
  addMember,
  Client,
  createApp,
  createProduct,
  mail,
  prisma,
  registerOwner,
  unique,
  type Owner,
} from './utils';

/** Regression tests for the November 2026 security review. */
describe('Security fixes', () => {
  let app: INestApplication;
  let owner: Owner;
  beforeAll(async () => {
    app = await createApp();
    owner = await registerOwner(app);
  });
  afterAll(async () => {
    await app.close();
  });

  describe('refunds', () => {
    it('rejects the same sale line listed twice in one return', async () => {
      const a = await createProduct(owner.client);
      const b = await createProduct(owner.client);
      const sale = (
        await owner.client.post('/sales', {
          items: [
            { productId: a.id, quantity: '1' },
            { productId: b.id, quantity: '1' },
          ],
          payments: [{ method: 'CASH', amount: '200' }],
        })
      ).body;
      const lineA = sale.items.find((i: any) => i.productId === a.id).id;
      const res = await owner.client.post(`/sales/${sale.id}/refunds`, {
        items: [
          { saleItemId: lineA, quantity: '1' },
          { saleItemId: lineA, quantity: '1' },
        ],
        method: 'CASH',
      });
      expect(res.status).toBe(400);
      const stock = await prisma(app).product.findUniqueOrThrow({ where: { id: a.id } });
      expect(stock.stock.toString()).toBe('9');
    });

    it('pays out only once when two returns race on the same line', async () => {
      const p = await createProduct(owner.client);
      const sale = (
        await owner.client.post('/sales', {
          items: [{ productId: p.id, quantity: '1' }],
          payments: [{ method: 'CASH', amount: '100' }],
        })
      ).body;
      const body = { items: [{ saleItemId: sale.items[0].id, quantity: '1' }], method: 'CASH' };
      const results = await Promise.all(
        Array.from({ length: 4 }, () => owner.client.post(`/sales/${sale.id}/refunds`, body)),
      );
      expect(results.filter((r) => r.status === 201).length).toBe(1);
      const out = await prisma(app).payment.findMany({
        where: { saleId: sale.id, direction: 'OUT' },
      });
      expect(out.length).toBe(1);
      expect(out[0].amount.toString()).toBe('100');
      const product = await prisma(app).product.findUniqueOrThrow({ where: { id: p.id } });
      expect(product.stock.toString()).toBe('10');
    });
  });

  describe('discounts', () => {
    it('blocks a cashier from discounting or changing tax, but allows a plain sale', async () => {
      const p = await createProduct(owner.client, { openingStock: '20' });
      const cashier = await addMember(app, owner, 'CASHIER');
      const base = {
        items: [{ productId: p.id, quantity: '1' }],
        payments: [{ method: 'CASH', amount: '100' }],
      };
      expect((await cashier.client.post('/sales', { ...base, discount: '100' })).status).toBe(403);
      expect(
        (
          await cashier.client.post('/sales', {
            ...base,
            items: [{ productId: p.id, quantity: '1', discount: '50' }],
          })
        ).status,
      ).toBe(403);
      expect((await cashier.client.post('/sales', { ...base, taxRate: '0.5' })).status).toBe(403);
      expect((await cashier.client.post('/sales', { ...base, taxRate: '0' })).status).toBe(201);
      expect((await owner.client.post('/sales', { ...base, discount: '10' })).status).toBe(201);
    });
  });

  describe('invitations', () => {
    it('does not add an existing account to a business until that person accepts', async () => {
      const other = await registerOwner(app);
      const roles = (await owner.client.get('/roles')).body as any[];
      const staff = roles.find((r) => r.systemKey === 'STAFF');
      expect(
        (
          await owner.client.post('/employees', {
            name: 'Them',
            email: other.email,
            roleId: staff.id,
          })
        ).status,
      ).toBe(201);

      const before = (await other.client.get('/auth/session')).body.tenants.map((t: any) => t.id);
      expect(before).not.toContain(owner.tenantId);
      expect(
        (await other.client.post('/auth/switch-tenant', { tenantId: owner.tenantId })).status,
      ).toBe(403);

      const members = (await owner.client.get('/employees')).body as any[];
      const pending = members.find((m) => m.user.id === other.userId);
      expect(pending.status).toBe('INVITED');
      // The inviter cannot skip the invitee's consent.
      expect(
        (await owner.client.patch(`/employees/${pending.id}`, { status: 'ACTIVE' })).status,
      ).toBe(400);

      const invite = mail(app).find((m) => m.to === other.email && m.template === 'invite')!;
      const id = new URL(invite.data.acceptLink).searchParams.get('id')!;
      // Nobody else can accept it on their behalf.
      const stranger = await registerOwner(app);
      expect((await stranger.client.post(`/invitations/${id}/accept`)).status).toBe(404);

      const accepted = await other.client.post(`/invitations/${id}/accept`);
      expect(accepted.status).toBe(200);
      expect(accepted.body.tenantId).toBe(owner.tenantId);
      expect(
        (await other.client.post('/auth/switch-tenant', { tenantId: owner.tenantId })).status,
      ).toBe(200);
    });

    it('lets the invitee decline', async () => {
      const other = await registerOwner(app);
      const roles = (await owner.client.get('/roles')).body as any[];
      const staff = roles.find((r) => r.systemKey === 'STAFF');
      await owner.client.post('/employees', { name: 'Them', email: other.email, roleId: staff.id });
      const invite = mail(app).find((m) => m.to === other.email && m.template === 'invite')!;
      const id = new URL(invite.data.acceptLink).searchParams.get('id')!;
      expect((await other.client.post(`/invitations/${id}/decline`)).status).toBe(200);
      expect(await prisma(app).membership.findUnique({ where: { id } })).toBeNull();
    });
  });

  describe('login responses', () => {
    it('answers a locked account exactly like an unknown email', async () => {
      const o = await registerOwner(app);
      for (let i = 0; i < 5; i++)
        await new Client(app).post('/auth/login', { email: o.email, password: 'WrongPass1' });
      const locked = await new Client(app).post('/auth/login', {
        email: o.email,
        password: o.password,
      });
      const unknown = await new Client(app).post('/auth/login', {
        email: `${unique()}@nowhere.local`,
        password: 'WrongPass1',
      });
      expect(locked.status).toBe(401);
      expect(locked.body.message).toBe(unknown.body.message);
    });
  });
});
