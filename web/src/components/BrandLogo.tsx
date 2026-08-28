import React from 'react';

interface Props {
  size?: number;
}

export default function BrandLogo({ size = 32 }: Props) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" xmlns="http://www.w3.org/2000/svg">
      <circle cx="50" cy="50" r="32" />
      <line x1="18" y1="50" x2="82" y2="50" />
      <line x1="50" y1="18" x2="50" y2="82" />
    </svg>
  );
}
