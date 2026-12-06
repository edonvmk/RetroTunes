import React from 'react';

export interface AquaButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary';
  size?: 'md' | 'sm';
}

export const AquaButton: React.FC<AquaButtonProps> = ({
  variant = 'default',
  size = 'md',
  className = '',
  type = 'button',
  children,
  ...rest
}) => {
  const classes = [
    'aqua-btn',
    variant === 'primary' ? 'primary' : '',
    size === 'sm' ? 'sm' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
};

export interface AquaSelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  compact?: boolean;
}

export const AquaSelect: React.FC<AquaSelectProps> = ({
  compact = false,
  className = '',
  children,
  ...rest
}) => {
  const classes = ['aqua-select', compact ? 'sm' : '', className].filter(Boolean).join(' ');
  return (
    <select className={classes} {...rest}>
      {children}
    </select>
  );
};

export interface AquaBannerProps extends React.HTMLAttributes<HTMLDivElement> {
  tone?: 'info' | 'warn' | 'danger';
}

export const AquaBanner: React.FC<AquaBannerProps> = ({
  tone = 'info',
  className = '',
  children,
  ...rest
}) => {
  const classes = ['aqua-banner', tone, className].filter(Boolean).join(' ');
  return (
    <div className={classes} {...rest}>
      {children}
    </div>
  );
};

export const AquaGroupBox: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className = '',
  children,
  ...rest
}) => {
  const classes = ['aqua-group-box', className].filter(Boolean).join(' ');
  return (
    <div className={classes} {...rest}>
      {children}
    </div>
  );
};
