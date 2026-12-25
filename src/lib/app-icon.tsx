import { ImageResponse } from 'next/og';

// The existing icon.svg mark, centred inside the maskable safe area.
export function appIcon(size: number): ImageResponse {
  return new ImageResponse(<svg width={size} height={size} viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg">
    <rect width="40" height="40" fill="#4A2052" />
    <path transform="translate(8 8)" d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" fill="#FFC247" />
  </svg>, { width: size, height: size });
}
