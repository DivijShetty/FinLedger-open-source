import type { ReactNode } from "react";

/** Inline validation message shared by the planning forms. */
export function FieldError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}
