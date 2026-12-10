import {setupNetwork} from '@msw/cloudflare';
import {afterAll, afterEach, beforeAll} from 'vitest';

export const network = setupNetwork();
network.configure({onUnhandledFrame: 'error'});

beforeAll(() => network.enable());
afterEach(() => network.resetHandlers());
afterAll(() => network.disable());
