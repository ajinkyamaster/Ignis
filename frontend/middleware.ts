import { NextRequest, NextResponse } from 'next/server';

// Google Identity treats localhost and 127.0.0.1 as different OAuth origins.
// Keep local browser sign-in on the documented localhost origin.
export function middleware(request: NextRequest) {
  if (request.headers.get('host')?.split(':')[0] === '127.0.0.1') {
    const url = request.nextUrl.clone();
    url.hostname = 'localhost';
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: '/' };
