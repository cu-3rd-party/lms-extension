import { expect, test } from 'bun:test';
import {
  buildAgentConfig,
  buildCallUrl,
  buildMultipartFormData,
  decodeFileContent,
  encodeBody,
  pollBackoffMs,
  validateCall,
  type McpCall,
} from '../../src/mcp/mcp-calls.ts';

// Чистая логика MCP-исполнителя (src/mcp/mcp-calls.ts): что расширение
// соглашается выполнить и что отдаёт агенту в конфиг.

const call = (patch: Partial<McpCall>): McpCall => ({
  id: 'call-1',
  method: 'GET',
  path: '/api/something',
  ...patch,
});

test('обычный вызов проходит', () => {
  expect(validateCall(call({}))).toBeNull();
  for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH']) {
    expect(validateCall(call({ method }))).toBeNull();
  }
});

test('путь вне /api/ отклоняется', () => {
  expect(validateCall(call({ path: '/learn/courses' }))).toContain('/api/');
  expect(validateCall(call({ path: 'api/something' }))).toContain('/api/');
  expect(validateCall(call({ path: '' }))).toContain('/api/');
});

test('абсолютный URL и обход каталога отклоняются', () => {
  expect(validateCall(call({ path: '/api/../evil' }))).toBe('недопустимый путь');
  expect(validateCall(call({ path: '/api/https://evil.example/' }))).toBe('недопустимый путь');
});

test('метод вне списка отклоняется', () => {
  expect(validateCall(call({ method: 'HEAD' }))).toContain('HEAD');
  expect(validateCall(call({ method: 'get' }))).toContain('get');
});

test('query приклеивается через ? и только когда есть', () => {
  expect(buildCallUrl('/api/x', 'a=1&b=2')).toBe('/api/x?a=1&b=2');
  expect(buildCallUrl('/api/x', null)).toBe('/api/x');
  expect(buildCallUrl('/api/x', '')).toBe('/api/x');
  expect(buildCallUrl('/api/x', undefined)).toBe('/api/x');
});

test('конфиг агента — валидный JSON с ключом в Authorization', () => {
  const config = JSON.parse(buildAgentConfig('secret-key'));
  expect(config).toEqual({
    mcpServers: {
      'cu-lms': {
        type: 'http',
        url: 'https://mcp.lmsapi.cu3rd.ru/mcp',
        headers: { Authorization: 'Bearer secret-key' },
      },
    },
  });
});

test('backoff растёт от 5 с и упирается в минуту', () => {
  expect(pollBackoffMs(1)).toBe(5000);
  expect(pollBackoffMs(2)).toBe(10000);
  expect(pollBackoffMs(3)).toBe(20000);
  expect(pollBackoffMs(10)).toBe(60000);
});

test('decodeFileContent декодирует base64 и data URL', () => {
  expect(new TextDecoder().decode(decodeFileContent('dGVzdA=='))).toBe('test');
  expect(new TextDecoder().decode(decodeFileContent('data:text/plain;base64,dGVzdA=='))).toBe(
    'test'
  );
});

test('decodeFileContent отклоняет мусор', () => {
  expect(() => decodeFileContent('не base64!')).toThrow('base64');
  expect(() => decodeFileContent('data:без-запятой')).toThrow('data URL');
});

test('multipart собирается в FormData с полями и файлом', async () => {
  const form = buildMultipartFormData({
    fields: { directory: 'tasks/2408617/solutions', disposition: 'attachment' },
    filename: 'test.txt',
    file_content_type: 'text/plain',
    file: 'dGVzdA==',
  });
  expect(form.get('directory')).toBe('tasks/2408617/solutions');
  expect(form.get('disposition')).toBe('attachment');
  const file = form.get('file') as File;
  expect(file.name).toBe('test.txt');
  // Bun дописывает charset=utf-8 к text/*, браузеры — нет: сверяем базовый тип.
  expect(file.type.split(';')[0]).toBe('text/plain');
  expect(await file.text()).toBe('test');
});

test('multipart без contentType отдаёт octet-stream, без filename — ошибку', () => {
  const form = buildMultipartFormData({ filename: 'a.bin', file: 'dGVzdA==' });
  expect((form.get('file') as File).type).toBe('application/octet-stream');
  expect(() => buildMultipartFormData({ filename: '', file: 'dGVzdA==' })).toThrow('filename');
});

test('encodeBody: текст уходит строкой, флага нет', () => {
  const bytes = new TextEncoder().encode('{"ok":true}');
  expect(encodeBody(bytes, 'application/json')).toEqual({ body: '{"ok":true}' });
  // даже без JSON content-type валидный UTF-8 считаем текстом
  expect(encodeBody(bytes, 'application/octet-stream')).toEqual({ body: '{"ok":true}' });
});

test('encodeBody: бинарь уходит base64 с флагом, байты не портятся', () => {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe, 0x00, 0x01]); // %PDF + бинарь
  const result = encodeBody(bytes, 'application/pdf');
  expect(result.body_base64).toBe(true);
  expect(Array.from(decodeFileContent(result.body ?? ''))).toEqual(Array.from(bytes));
});
