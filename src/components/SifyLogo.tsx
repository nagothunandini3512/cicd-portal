import React from 'react';

interface SifyLogoProps {
  variant?: 'light-bg' | 'dark-bg' | 'compact';
  showTagline?: boolean;
  className?: string;
}

export const SifyLogo: React.FC<SifyLogoProps> = ({
  variant = 'light-bg',
  showTagline = false,
  className = '',
}) => {
  const secondaryColor = variant === 'dark-bg' ? '#FFFFFF' : '#0C3346';
  const taglineColor = variant === 'dark-bg' ? '#B9D0DC' : '#476273';

  if (variant === 'compact') {
    return (
      <svg
        width="30"
        height="24"
        viewBox="0 0 64 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={className}
        aria-label="Sify"
      >
        <text
          x="2"
          y="31"
          fill="#A3D42B"
          fontFamily="'Plus Jakarta Sans', sans-serif"
          fontWeight="800"
          fontSize="30"
          letterSpacing="-1.5"
        >
          sify
        </text>
        <rect x="52" y="4" width="6" height="6" rx="1" fill="#A3D42B" />
      </svg>
    );
  }

  return (
    <div className={`inline-flex flex-col leading-none select-none ${className}`}>
      <div className="inline-flex items-baseline gap-1">
        <span className="inline-flex items-start font-extrabold tracking-tight text-[21px] text-[#9BC920]">
          <span>sify</span>
          <span
            className="inline-block w-[5px] h-[5px] rounded-[1px] bg-[#9BC920] ml-[1px] mt-[3px]"
            aria-hidden="true"
          />
        </span>
        <span
          className="font-semibold tracking-tight text-[19px]"
          style={{ color: secondaryColor }}
        >
          cloudinfinit
        </span>
      </div>
      {showTagline && (
        <span
          className="text-[10px] font-medium tracking-wide mt-0.5 pl-4"
          style={{ color: taglineColor }}
        >
          Your Enterprise Cloud
        </span>
      )}
    </div>
  );
};
