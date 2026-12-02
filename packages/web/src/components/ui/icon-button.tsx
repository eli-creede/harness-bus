import type { ComponentProps } from 'react';
import { Button } from './button';

export function IconButton({ label, size = 'iconSm', ...rest }: { label: string } & Omit<ComponentProps<typeof Button>, 'title' | 'aria-label'>) {
  return <Button variant="ghost" size={size} title={label} aria-label={label} {...rest} />;
}
