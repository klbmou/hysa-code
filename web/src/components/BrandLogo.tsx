import React from 'react';

interface Props {
  size?: number;
  onClick?: () => void;
  className?: string;
  title?: string;
}

export default function BrandLogo({ size = 32, onClick, className, title }: Props) {
  const svg = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden={title ? undefined : true}
      style={{ display: 'block' }}
    >
      <rect x="3" y="3" width="18" height="18" rx="6" stroke="#D8C45A" strokeWidth="1.6" />
      <path d="M8 7.25V16.75" stroke="#D8C45A" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M16 7.25V16.75" stroke="#D8C45A" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M8 12H16" stroke="#D8C45A" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M10.2 9.4L13.8 14.6" stroke="#D8C45A" strokeWidth="1.2" strokeLinecap="round" opacity="0.9" />
    </svg>
  );
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={className}
        title={title || 'Go to landing page'}
        style={{ background: 'none', border: 'none', padding: 0, margin: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'inherit', lineHeight: 0 }}
      >
        {svg}
      </button>
    );
  }
  return <span className={className} title={title} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', lineHeight: 0 }}>{svg}</span>;
}
