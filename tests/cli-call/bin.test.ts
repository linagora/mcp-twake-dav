import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { calendarObjects, startFakeDav } from '../helpers/fake-dav.js';

const bin = fileURLToPath(new URL('../../build/index.js', import.meta.url));
const fake = fileURLToPath(new URL('./fake-server.mjs', import.meta.url));

function run(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string; err: string; ms: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr.on('data', (c: Buffer) => (err += c.toString()));
    child.on('close', (code) => resolve({ code, out, err, ms: Date.now() - started }));
  });
}

describe.skipIf(!existsSync(bin))('the built binary', { timeout: 30_000 }, () => {
  it('runs call and exits on its own after a call', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cli-bin-'));
    const r = await run(['call', 'echo', '--arg', 'text=hi'], { PATH: process.env.PATH, TWAKE_AI_HOME: home, TWAKE_MCP_CLI_SERVER: JSON.stringify([process.execPath, fake]) });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ text: 'hi' });
    expect(r.ms).toBeLessThan(15_000);
  });

  it('still starts the MCP server without a subcommand', async () => {
    // no configuration: the server says what is missing and exits non-zero, as before this change
    const r = await run([], { PATH: process.env.PATH });
    expect(r.code).not.toBe(0);
    expect(r.out).toBe('');
  });

  // Kiritimati is 25 hours ahead of Pago Pago: it is never the same day in both
  it.each(['Pacific/Kiritimati', 'pacific/kiritimati'])('reads the times and the days of the user, in %s, not those of the machine', async (timeZone) => {
    const dav = await startFakeDav();
    dav.handler = (req) => (req.method === 'PUT' ? { status: 201 } : req.method === 'REPORT' ? calendarObjects([]) : null);
    const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: {} } });
    let asked = '';
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      asked = req.params.message;
      return { action: 'accept', content: {} };
    });
    const env = { PATH: process.env.PATH ?? '', TZ: 'Pacific/Pago_Pago', USER_TIMEZONE: timeZone, DAV_URL: dav.url, DAV_USERNAME: 'alice@example.com', DAV_PASSWORD: 'p' };
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env, stderr: 'ignore' }));
      const day = (days: number) => new Date(Date.now() + (14 + days * 24) * 3_600_000).toISOString().slice(0, 10);

      await client.callTool({ name: 'create_event', arguments: { title: 'Point', start: 'tomorrow at 2pm', end: 'tomorrow at 3pm' } });
      expect(asked).toContain(`When: ${day(1)} 14:00 → 15:00`);
      // 14:00 there is midnight in UTC
      expect(dav.requests.find((req) => req.method === 'PUT')?.body).toContain(`DTSTART:${day(1).replaceAll('-', '')}T000000Z`);

      await client.callTool({ name: 'get_todays_schedule', arguments: {} });
      // and 23:59:59 is 09:59:59 in UTC
      expect(dav.requests.findLast((req) => req.method === 'REPORT')?.body).toContain(`end="${day(0).replaceAll('-', '')}T095959Z"`);
    } finally {
      await client.close();
      await dav.close();
    }
  });
});
