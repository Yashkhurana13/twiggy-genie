import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Twiggy', short_name: 'Twiggy', description: 'Food ordering with Genie.',
    start_url: '/', scope: '/', display: 'standalone',
    background_color: '#FFFFFF', theme_color: '#4A2052',
    icons: [
      { src: '/app-icons/192', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/app-icons/512', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
