import { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type Context = { params: Promise<{ path: string[] }> };

async function forward(request: NextRequest, context: Context): Promise<Response> {
  const { path } = await context.params;
  const base = process.env.BACKEND_URL || 'http://localhost:8000';
  const target = `${base}/api/${path.map(encodeURIComponent).join('/')}${request.nextUrl.search}`;
  const headers = new Headers();
  for (const name of ['authorization', 'content-type', 'x-ignis-guest-id']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(),
      cache: 'no-store',
      signal: request.signal,
    });
    const outgoing = new Headers();
    outgoing.set('Content-Type', upstream.headers.get('Content-Type') || 'application/json');
    outgoing.set('Cache-Control', 'no-store, no-transform');
    if (outgoing.get('Content-Type')?.includes('text/event-stream')) {
      outgoing.set('X-Accel-Buffering', 'no');
    }
    return new Response(upstream.body, { status: upstream.status, headers: outgoing });
  } catch {
    return Response.json({ detail: 'Ignis backend is unavailable' }, { status: 502 });
  }
}

export async function GET(request: NextRequest, context: Context) { return forward(request, context); }
export async function POST(request: NextRequest, context: Context) { return forward(request, context); }
export async function DELETE(request: NextRequest, context: Context) { return forward(request, context); }
