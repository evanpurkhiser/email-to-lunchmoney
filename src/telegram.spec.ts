import {env} from 'cloudflare:workers';
import {http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

import {network} from '../test/network';

import {sendTelegramMessage} from './telegram';

describe('sendTelegramMessage', () => {
  it('should send a message to Telegram API successfully', async () => {
    env.TELEGRAM_TOKEN = 'test_token_123';
    env.TELEGRAM_CHAT_ID = 'test_chat_id_456';

    const message = 'Test message with *markdown*';

    const sendMessage = vi.fn(() =>
      HttpResponse.json({ok: true, result: {message_id: 123}}),
    );
    network.use(
      http.post('https://api.telegram.org/bottest_token_123/sendMessage', sendMessage),
    );

    await sendTelegramMessage(env, message);
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it('should skip sending when credentials are not configured', async () => {
    env.TELEGRAM_TOKEN = undefined;
    env.TELEGRAM_CHAT_ID = undefined;

    const message = 'Test message';

    await sendTelegramMessage(env, message);
  });

  it('should handle API errors gracefully', async () => {
    env.TELEGRAM_TOKEN = 'test_token';
    env.TELEGRAM_CHAT_ID = 'test_chat_id';

    const message = 'Test message';

    const sendMessage = vi.fn(() =>
      HttpResponse.json(
        {ok: false, error_code: 400, description: 'Bad Request'},
        {status: 400},
      ),
    );
    network.use(
      http.post('https://api.telegram.org/bottest_token/sendMessage', sendMessage),
    );

    await sendTelegramMessage(env, message);
    expect(sendMessage).toHaveBeenCalledOnce();
  });
});
