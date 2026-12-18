// Test-only: a local HTTP server that records requests and plays back queued replies.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  path: string;
  /** Header names are lower case. */
  headers: Record<string, string>;
  bodyText: string;
}

export interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  text?: string;
  /** Take the request and never answer. */
  hang?: true;
  /** Answer this many milliseconds late. */
  delayMs?: number;
  /** Send the headers (with the full content-length) and half the body, then cut the connection. */
  dropBody?: true;
}

export interface FakeServer {
  /** http://127.0.0.1:<port> */
  readonly url: string;
  readonly requests: RecordedRequest[];
  /** Requests that arrived with no reply queued. */
  readonly unexpected: number;
  reply(...replies: FakeReply[]): void;
  close(): Promise<void>;
}

export async function startFakeServer(): Promise<FakeServer> {
  const requests: RecordedRequest[] = [];
  const queue: FakeReply[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let unexpected = 0;

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) {
        headers[name] = Array.isArray(value) ? value.join(', ') : (value ?? '');
      }
      requests.push({
        method: req.method ?? '',
        path: req.url ?? '',
        headers,
        bodyText: Buffer.concat(chunks).toString('utf8'),
      });

      const reply = queue.shift();
      if (!reply) {
        unexpected += 1;
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"code":"fake_server_nothing_queued","message":"no reply was queued"}');
        return;
      }
      if (reply.hang) return;

      const send = () => {
        const body = Buffer.from(reply.json !== undefined ? JSON.stringify(reply.json) : (reply.text ?? ''));
        const replyHeaders: Record<string, string> = { 'access-control-allow-origin': '*' };
        if (reply.json !== undefined) replyHeaders['content-type'] = 'application/json';
        Object.assign(replyHeaders, reply.headers);
        if (reply.dropBody) {
          res.writeHead(reply.status ?? 200, { ...replyHeaders, 'content-length': String(body.length) });
          res.write(body.subarray(0, Math.floor(body.length / 2)), () => res.socket?.destroy());
          return;
        }
        res.writeHead(reply.status ?? 200, replyHeaders);
        res.end(body);
      };
      if (reply.delayMs === undefined) {
        send();
        return;
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        send();
      }, reply.delayMs);
      timers.add(timer);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  let closed: Promise<void> | undefined;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    get unexpected() {
      return unexpected;
    },
    reply: (...replies) => void queue.push(...replies),
    close() {
      closed ??= new Promise<void>((resolve) => {
        for (const timer of timers) clearTimeout(timer);
        // Hanging and keep-alive connections would otherwise keep close() waiting.
        server.closeAllConnections();
        server.close(() => resolve());
      });
      return closed;
    },
  };
}
