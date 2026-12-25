import type { SVGProps } from 'react';

const paths = {
  home: 'm3 10 9-7 9 7M5 9v12h5v-7h4v7h5V9',
  search: 'M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  pin: 'M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  'chevron-down': 'm6 9 6 6 6-6',
  'chevron-right': 'm9 6 6 6-6 6',
  'arrow-left': 'M20 12H4m7-7-7 7 7 7',
  bag: 'M5 7h14l1 14H4L5 7Zm3 0V6a4 4 0 0 1 8 0v1',
  receipt: 'M5 3h14v18l-3-2-4 2-4-2-3 2V3Zm4 5h6m-6 4h6m-6 4h3',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a8 6 0 0 1 16 0v2',
  spark: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z',
  star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  close: 'm6 6 12 12M6 18 18 6',
  check: 'm5 12 4 4L19 6',
  'shield-check': 'm12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Zm-4 9 3 3 5-6',
  leaf: 'M4 20c0-6 4-10 12-12M4 16C0 6 12 3 21 3c0 10-4 18-13 15',
  flame: 'M13 3c1 5 6 6 6 12a7 7 0 0 1-14 0c0-4 3-6 3-6 0 3 2 4 2 4 3-3 3-7 3-10Zm-1 10c-1 3-3 3-3 5a3 3 0 0 0 6 0c0-2-2-3-3-5Z',
  mic: 'M15 5v7a3 3 0 0 1-6 0V5a3 3 0 0 1 6 0ZM5 11v1a7 7 0 0 0 14 0v-1M12 19v3m-4 0h8',
  send: 'm3 3 19 9-19 9 4-9-4-9Zm4 9h15',
  scooter: 'M8 17h7l3-9h-3m2-4h3v4l2 9M8 17l-2-5H3m3 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6Zm13 0a3 3 0 1 1 0-6 3 3 0 0 1 0 6ZM8 8h5',
  'chef-hat': 'M7 15a5 5 0 1 1 1-10 5 5 0 0 1 8 0 5 5 0 1 1 1 10v6H7v-6Zm0 2h10M10 11v3m4-3v3',
  package: 'm3 7 9-4 9 4v10l-9 4-9-4V7Zm0 0 9 4 9-4M12 11v10M7 5l10 4v4',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  sliders: 'M3 6h7m4 0h7M3 18h7m4 0h7M3 12h12m4 0h2M10 3v6m5 0v6m-5 0v6',
} as const;

export type IconName = keyof typeof paths;
export type IconProps = Omit<SVGProps<SVGSVGElement>, 'name' | 'strokeWidth'> & { name: IconName; size?: number };

export function Icon({ name, size = 20, ...props }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}><path d={paths[name]} /></svg>;
}
