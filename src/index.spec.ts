import {env, SELF} from 'cloudflare:test';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import fixtureEmail from './fixtures/example.eml?raw';
import {overrideProcessors} from './index';
import type {EmailProcessor, LunchMoneyAction} from './types';

describe('/ingest Endpoint', () => {
  const exampleAction: LunchMoneyAction = {
    type: 'update',
    match: {expectedPayee: 'Example Payee', expectedTotal: 100},
    note: 'Updated note',
  };

  const exampleProcessor: EmailProcessor = {
    identifier: 'example',
    matchEmail: vi.fn(() => true),
    process: vi.fn(() => Promise.resolve(exampleAction)),
  };

  beforeEach(() => {
    overrideProcessors([exampleProcessor]);
  });

  it('returns 401 when Authorization header is missing', async () => {
    const request = new Request('http://localhost/ingest', {
      method: 'POST',
      body: btoa(fixtureEmail),
    });

    const response = await SELF.fetch(request);

    expect(response.status).toBe(401);
    const body = await response.text();
    expect(body).toBe('Unauthorized');
  });

  it('returns 401 when Authorization header has invalid format', async () => {
    const request = new Request('http://localhost/ingest', {
      method: 'POST',
      headers: {Authorization: 'InvalidFormat token123'},
      body: btoa(fixtureEmail),
    });

    const response = await SELF.fetch(request);

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toBe('Bad Request');
  });

  it('returns 401 when token is invalid', async () => {
    const request = new Request('http://localhost/ingest', {
      method: 'POST',
      headers: {Authorization: 'Bearer wrong-token'},
      body: btoa(fixtureEmail),
    });

    const response = await SELF.fetch(request);

    expect(response.status).toBe(401);
    const body = await response.text();
    expect(body).toBe('Unauthorized');
  });

  it('returns 400 when request body is empty', async () => {
    const request = new Request('http://localhost/ingest', {
      method: 'POST',
      headers: {Authorization: `Bearer ${env.INGEST_TOKEN}`},
      body: '',
    });

    const response = await SELF.fetch(request);

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body).toEqual({error: 'Empty request body'});
  });

  it('returns 202 and processes email with valid token', async () => {
    const request = new Request('http://localhost/ingest', {
      method: 'POST',
      headers: {Authorization: `Bearer ${env.INGEST_TOKEN}`},
      body: btoa(fixtureEmail),
    });

    const response = await SELF.fetch(request);

    expect(response.status).toBe(202);
    const body = await response.json();
    expect(body).toEqual({message: 'Accepted'});

    // Verify action was stored correctly
    const {results} = await env.DB.prepare('SELECT * FROM lunchmoney_actions').all();
    expect(results).toHaveLength(1);
    expect(results[0].action).toEqual(JSON.stringify(exampleAction));
  });

  async function ingest(rawEmail: string) {
    const request = new Request('http://localhost/ingest', {
      method: 'POST',
      headers: {Authorization: `Bearer ${env.INGEST_TOKEN}`},
      body: btoa(rawEmail),
    });

    const response = await SELF.fetch(request);
    expect(response.status).toBe(202);
  }

  it('processes an email once when its Message-ID is sent again', async () => {
    const emailWithId = `Message-ID: <receipt-1@example.com>\r\n${fixtureEmail}`;
    await ingest(emailWithId);
    await ingest(emailWithId);

    const {results} = await env.DB.prepare('SELECT * FROM lunchmoney_actions').all();
    expect(results).toHaveLength(1);
  });

  it('processes an email again when it failed the first time', async () => {
    const failingProcessor: EmailProcessor = {
      identifier: 'failing',
      matchEmail: () => true,
      process: vi.fn(() => Promise.reject(new Error('parse failed'))),
    };
    overrideProcessors([failingProcessor]);

    const emailWithId = `Message-ID: <receipt-1@example.com>\r\n${fixtureEmail}`;
    await ingest(emailWithId);

    // Ingest processes in the background, so wait for the failure to clear
    // the recorded Message-ID before sending the email again
    await vi.waitFor(async () => {
      const {results} = await env.DB.prepare('SELECT * FROM received_emails').all();
      expect(results).toHaveLength(0);
    });
    await ingest(emailWithId);

    await vi.waitFor(() => expect(failingProcessor.process).toHaveBeenCalledTimes(2));
  });

  it('processes an email without a Message-ID each time it is sent', async () => {
    await ingest(fixtureEmail);
    await ingest(fixtureEmail);

    const {results} = await env.DB.prepare('SELECT * FROM lunchmoney_actions').all();
    expect(results).toHaveLength(2);
  });
});

describe('/process Endpoint', () => {
  it('returns 401 when Authorization header is missing', async () => {
    const request = new Request('http://localhost/process', {
      method: 'POST',
    });

    const response = await SELF.fetch(request);

    expect(response.status).toBe(401);
    const body = await response.text();
    expect(body).toBe('Unauthorized');
  });

  it('returns 202 and schedules processing with valid token', async () => {
    const request = new Request('http://localhost/process', {
      method: 'POST',
      headers: {Authorization: `Bearer ${env.INGEST_TOKEN}`},
    });

    const response = await SELF.fetch(request);

    expect(response.status).toBe(202);
    const body = await response.json();
    expect(body).toEqual({message: 'Accepted'});
  });
});
