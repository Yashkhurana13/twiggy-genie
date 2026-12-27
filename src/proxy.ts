import { NextResponse, type NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (/^\/(?:api|mcp)(?:\/|$)/.test(path) || path.startsWith('/_next/') || path.startsWith('/food/') || path.startsWith('/app-icons/')
    || /^\/(?:icon\.svg|apple-icon|favicon\.ico|robots\.txt|sitemap\.xml|manifest\.webmanifest)$/.test(path)) {
    return NextResponse.next();
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'",
    "connect-src 'self' wss://generativelanguage.googleapis.com", "media-src 'self' blob:", "worker-src 'self' blob:",
    "frame-ancestors 'none'", "base-uri 'self'", "object-src 'none'", "form-action 'self'",
  ].join('; ');
  // Overwrite client-supplied values before Next extracts the rendering nonce.
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = {
  matcher: ['/((?!api(?:/|$)|mcp(?:/|$)|_next/|food/|app-icons/|icon\\.svg$|apple-icon$|favicon\\.ico$|robots\\.txt$|sitemap\\.xml$|manifest\\.webmanifest$).*)'],
};
