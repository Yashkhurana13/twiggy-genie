import { expect, it } from 'vitest';
import AppleIcon, { size, contentType } from '@/app/apple-icon';
import { GET } from '@/app/app-icons/[size]/route';

async function pngSize(response: Response) {
  expect(response.headers.get('content-type')).toBe('image/png');
  const data = Buffer.from(await response.arrayBuffer());
  expect(data.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return [data.readUInt32BE(16), data.readUInt32BE(20)];
}
it('renders an Apple touch PNG at 180 pixels', async () => {
  expect(size).toEqual({ width: 180, height: 180 });
  expect(contentType).toBe('image/png');
  expect(await pngSize(AppleIcon())).toEqual([180, 180]);
});
it.each(['192', '512'])('renders a real %s pixel manifest icon', async size => {
  expect(await pngSize(await GET(new Request(`https://twiggy.test/app-icons/${size}`), { params: Promise.resolve({ size }) }))).toEqual([Number(size), Number(size)]);
});
it('rejects arbitrary icon dimensions', async () => {
  expect((await GET(new Request('https://twiggy.test/app-icons/99999'), { params: Promise.resolve({ size: '99999' }) })).status).toBe(404);
});
