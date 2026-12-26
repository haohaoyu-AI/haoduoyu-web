export const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

export function json(data, status = 200, headers = {}) {
  return Response.json(data, {status, headers: {...privateHeaders, ...headers}});
}

export const missing = () => json({error: 'NOT_FOUND'}, 404);
