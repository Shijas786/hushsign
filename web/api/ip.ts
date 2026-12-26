export const config = { runtime: 'edge' };

export default (req: Request) =>
  Response.json({ ip: req.headers.get('x-real-ip') }, { headers: { 'cache-control': 'no-store' } });
