import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toApiError } from './apiError.js';

describe('toApiError', () => {
  it('reads the API error envelope, including field errors', () => {
    const result = toApiError({
      response: {
        status: 400,
        data: { error: { code: 'VALIDATION_ERROR', message: 'Check the fields.', details: { email: 'Bad email.' } } },
      },
    });
    assert.deepEqual(result, {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Check the fields.',
      fieldErrors: { email: 'Bad email.' },
    });
  });

  it('falls back to a generic message when the body is not the API envelope', () => {
    const result = toApiError({ response: { status: 502, data: '<html>Bad gateway</html>' } });
    assert.equal(result.status, 502);
    assert.equal(result.code, 'UNKNOWN_ERROR');
    assert.deepEqual(result.fieldErrors, {});
    assert.doesNotMatch(result.message, /html/i);
  });

  it('describes network failures and timeouts', () => {
    assert.equal(toApiError({ request: {}, code: 'ERR_NETWORK' }).code, 'NETWORK_ERROR');
    assert.equal(toApiError({ code: 'ECONNABORTED' }).code, 'NETWORK_ERROR');
  });

  it('explains a timeout answered by a proxy (no API error body) instead of a vague failure', () => {
    for (const data of ['', '<html>Gateway Time-out</html>', undefined]) {
      const result = toApiError({ response: { status: 504, data } });
      assert.equal(result.status, 504);
      assert.equal(result.code, 'UNKNOWN_ERROR');
      assert.match(result.message, /took too long/i);
      assert.doesNotMatch(result.message, /html/i);
    }
  });

  it('keeps the API message when the server itself reports a timeout', () => {
    const result = toApiError({ response: { status: 504, data: { error: { code: 'GEMINI_TIMEOUT', message: 'Reading the label took too long.' } } } });
    assert.equal(result.code, 'GEMINI_TIMEOUT');
    assert.equal(result.message, 'Reading the label took too long.');
  });

  it('explains an oversized upload rejected by a proxy', () => {
    assert.match(toApiError({ response: { status: 413, data: 'Payload Too Large' } }).message, /too large/i);
  });

  it('tells a client-side timeout apart from a lost connection, keeping the same error code', () => {
    const timeout = toApiError({ code: 'ECONNABORTED', message: 'timeout of 100000ms exceeded', request: {} });
    assert.equal(timeout.code, 'NETWORK_ERROR');
    assert.match(timeout.message, /took too long/i);
    const offline = toApiError({ code: 'ERR_NETWORK', request: {} });
    assert.equal(offline.code, 'NETWORK_ERROR');
    assert.match(offline.message, /reach the server/i);
  });

  it('never throws on unexpected input', () => {
    assert.equal(toApiError(undefined).code, 'CLIENT_ERROR');
    assert.equal(toApiError(new Error('boom')).code, 'CLIENT_ERROR');
  });
});
