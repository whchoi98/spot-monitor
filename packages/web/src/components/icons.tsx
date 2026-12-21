import type { ReactNode } from 'react';

/** 16px line icons drawn in the text color. They carry no name: the control around them has one. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const SunIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.58 3.58l1.06 1.06M11.36 11.36l1.06 1.06M3.58 12.42l1.06-1.06M11.36 4.64l1.06-1.06" />
  </Icon>
);

export const MoonIcon = () => (
  <Icon>
    <path d="M13.25 9.6A5.6 5.6 0 0 1 6.4 2.75a5.6 5.6 0 1 0 6.85 6.85Z" />
  </Icon>
);

export const SystemIcon = () => (
  <Icon>
    <rect x="2" y="2.75" width="12" height="8.5" rx="1.5" />
    <path d="M5.75 13.75h4.5M8 11.25v2.5" />
  </Icon>
);

export const SearchIcon = () => (
  <Icon>
    <circle cx="7" cy="7" r="4.25" />
    <path d="m10.25 10.25 3.25 3.25" />
  </Icon>
);

/** The direction a column is sorted in: up for ascending. Smaller than the others, it sits next to a column name. */
export const SortIcon = ({ dir }: { dir: 'asc' | 'desc' }) => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d={dir === 'asc' ? 'M6 10V2.5M2.75 5.5 6 2.25 9.25 5.5' : 'M6 2v7.5M2.75 6.5 6 9.75 9.25 6.5'} />
  </svg>
);

/** Marks an option that is on, next to its name. */
export const CheckIcon = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M2.5 6.5 5 9l4.5-5.5" />
  </svg>
);

/** Points right; turned down by the disclosure it belongs to when that is open. */
export const ChevronIcon = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M4.5 2.5 8 6l-3.5 3.5" />
  </svg>
);

export const CloseIcon = () => (
  <Icon>
    <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
  </Icon>
);

/** A rise or a fall, next to a signed number. Filled and small: it repeats what the sign says. */
export const TriangleIcon = ({ dir }: { dir: 'up' | 'down' }) => (
  <svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor" aria-hidden="true" focusable="false">
    <path d={dir === 'up' ? 'M4 1 7.5 7h-7Z' : 'M4 7 .5 1h7Z'} />
  </svg>
);

/** The watchlist mark: an outline while the type is not on the list, filled when it is. */
export const StarIcon = ({ filled }: { filled: boolean }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="m8 2.25 1.76 3.57 3.94.57-2.85 2.78.67 3.92L8 11.24l-3.52 1.85.67-3.92L2.3 6.39l3.94-.57Z" />
  </svg>
);

export const ArrowLeftIcon = () => (
  <Icon>
    <path d="M13 8H3M7 4 3 8l4 4" />
  </Icon>
);

/** A speech balloon: the chat panel. */
export const ChatIcon = () => (
  <Icon>
    <path d="M3.5 2.75h9a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H8.25L5 13.25v-2.5H3.5A1.5 1.5 0 0 1 2 9.25v-5a1.5 1.5 0 0 1 1.5-1.5Z" />
  </Icon>
);
