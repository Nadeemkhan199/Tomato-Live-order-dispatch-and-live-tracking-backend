import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { auth, buildApp, createOrder, provision, resetAll } from './helpers';

describe('support: grounded answers (no invented status)', () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    resetAll();
    app = buildApp();
  });

  it('answers "where is my order?" strictly from real order data', async () => {
    const { customers, restaurants } = await provision(app, undefined, { riders: 0, restaurants: 1, customers: 1 });
    const created = await createOrder(app, customers[0], restaurants[0].id, 'sup-where');

    const res = await request(app)
      .post('/api/support/ask')
      .set(auth(customers[0].token))
      .send({ question: 'where is my order?', order_id: created.body.id });

    expect(res.status).toBe(200);
    expect(res.body.grounded).toBe(true);
    expect(res.body.order_id).toBe(created.body.id);
    expect(res.body.status).toBe('PLACED');
    expect(res.body.answer).toContain('PLACED');
    expect(res.body.tools_used).toContain('get_order');
    expect(res.body.data.order.status).toBe('PLACED');
  });

  it('classifies "why is it late?" from the order state and never invents one', async () => {
    const { customers, restaurants } = await provision(app, undefined, { riders: 0, restaurants: 1, customers: 1 });
    const created = await createOrder(app, customers[0], restaurants[0].id, 'sup-late');

    const res = await request(app)
      .post('/api/support/ask')
      .set(auth(customers[0].token))
      .send({ question: 'why is it late?', order_id: created.body.id });

    expect(res.status).toBe(200);
    expect(res.body.grounded).toBe(true);
    expect(res.body.delay_reason).toBe('AWAITING_PAYMENT');
    expect(res.body.answer).toContain('Waiting for payment');
    expect(res.body.tools_used).toContain('classify_delay');
  });

  it('never invents a status for an unknown order', async () => {
    const { customers } = await provision(app, undefined, { riders: 0, restaurants: 0, customers: 1 });
    const res = await request(app)
      .post('/api/support/ask')
      .set(auth(customers[0].token))
      .send({ question: 'where is my order?', order_id: 'ord_missing' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBeNull();
    expect(res.body.answer).toContain('could not find');
    expect(res.body.grounded).toBe(true);
  });

  it("resolves the customer's latest active order when no id is supplied", async () => {
    const { customers, restaurants } = await provision(app, undefined, { riders: 0, restaurants: 1, customers: 1 });
    const created = await createOrder(app, customers[0], restaurants[0].id, 'sup-latest');

    const res = await request(app)
      .post('/api/support/ask')
      .set(auth(customers[0].token))
      .send({ question: 'where is my order?' });

    expect(res.status).toBe(200);
    expect(res.body.order_id).toBe(created.body.id);
    expect(res.body.status).toBe('PLACED');
  });

  it('requires authentication', async () => {
    const res = await request(app).post('/api/support/ask').send({ question: 'hi' });
    expect(res.status).toBe(401);
  });

  it('restricts ops delay classification to staff', async () => {
    const { customers, restaurants } = await provision(app, undefined, { riders: 0, restaurants: 1, customers: 1 });
    const created = await createOrder(app, customers[0], restaurants[0].id, 'sup-ops');

    const forbidden = await request(app)
      .post('/api/support/classify-delay')
      .set(auth(customers[0].token))
      .send({ order_id: created.body.id });
    expect(forbidden.status).toBe(403);

    const ok = await request(app)
      .post('/api/support/classify-delay')
      .set(auth(restaurants[0].token))
      .send({ order_id: created.body.id });
    expect(ok.status).toBe(200);
    expect(ok.body.classification.reason).toBe('AWAITING_PAYMENT');
  });
});
