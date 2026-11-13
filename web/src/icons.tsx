import React from 'react';

const P: Record<string, React.ReactNode> = {
  refresh: <><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" /><path d="M12.5 1.5v3h-3" /></>,
  search: <><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3.5 3.5" /></>,
  grid: <>{[2.5, 7, 11.5].flatMap((x) => [2.5, 7, 11.5].map((y) => <rect key={`${x}${y}`} x={x - 1} y={y - 1} width="2.5" height="2.5" fill="currentColor" stroke="none" />))}</>,
  panel: <><rect x="1.5" y="2.5" width="13" height="11" /><path d="M6 2.5v11" /></>,
  'angle-left': <path d="m10 3-5 5 5 5" />,
  'angle-right': <path d="m6 3 5 5-5 5" />,
  'angle-down': <path d="m3 6 5 5 5-5" />,
  'caret-down': <path d="M4 6h8l-4 5z" fill="currentColor" stroke="none" />,
  close: <path d="m3 3 10 10M13 3 3 13" />,
  sun: <><circle cx="8" cy="8" r="3" />{[0, 45, 90, 135, 180, 225, 270, 315].map((a) => <path key={a} d="M8 1.2v1.6" transform={`rotate(${a} 8 8)`} />)}</>,
  moon: <path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z" />,
  monitor: <><rect x="1.5" y="2.5" width="13" height="8.5" /><path d="M5.5 14h5M8 11v3" /></>,
  help: <><circle cx="8" cy="8" r="6.5" /><path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.4" /><circle cx="8" cy="11.6" r=".4" fill="currentColor" /></>,
  settings: <><circle cx="8" cy="8" r="2.2" /><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" /></>,
  terminal: <><rect x="1.5" y="2.5" width="13" height="11" /><path d="m4.5 6 2 2-2 2M8 10.5h3.5" /></>,
  external: <><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5" /><path d="M12 9.5v4H2.5V4h4" /></>,
  'status-positive': <><circle cx="8" cy="8" r="6.5" /><path d="m5 8.2 2 2 4-4.2" /></>,
  'status-negative': <><circle cx="8" cy="8" r="6.5" /><path d="m5.6 5.6 4.8 4.8M10.4 5.6l-4.8 4.8" /></>,
  'status-stopped': <><circle cx="8" cy="8" r="6.5" /><path d="M5.5 8h5" /></>,
  'status-info': <><circle cx="8" cy="8" r="6.5" /><path d="M8 7v4.5" /><circle cx="8" cy="4.8" r=".5" fill="currentColor" /></>,
  'status-warning': <><path d="M8 1.8 14.5 13.5h-13z" /><path d="M8 6v3.5" /><circle cx="8" cy="11.5" r=".5" fill="currentColor" /></>,
  copy: <><rect x="5.5" y="5.5" width="8" height="8" /><path d="M10.5 3.5v-1h-8v8h1" /></>,
  add: <path d="M8 2.5v11M2.5 8h11" />,
  menu: <path d="M2 4h12M2 8h12M2 12h12" />,
  bell: <><path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1H3z" /><path d="M6.5 14h3" /></>,
};

export function Icon({ name, size = 16, className = '' }: { name: keyof typeof P | string; size?: number; className?: string }) {
  if (name === 'spinner')
    return (
      <svg className={`ic spin ${className}`} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M8 1.5a6.5 6.5 0 1 1-6.5 6.5" />
      </svg>
    );
  return (
    <svg className={`ic ${className}`} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" strokeLinejoin="miter">
      {P[name]}
    </svg>
  );
}
