import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Case-insensitive name comparison for user-facing option lists. */
export function compareOptionNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" }) || a.localeCompare(b);
}

export function isOtherOption(name: string): boolean {
  return name.trim().toLowerCase() === "other";
}

/** Alphabetical by name, always keeping a literal "Other" option last. */
export function sortWithOtherLast<T extends { name: string }>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      Number(isOtherOption(a.name)) - Number(isOtherOption(b.name)) ||
      compareOptionNames(a.name, b.name),
  );
}

/** The user's default account first, the remaining accounts alphabetical by name. */
export function sortAccountsWithDefault<T extends { name: string }>(
  items: readonly T[],
  defaultAccountId: string | null | undefined,
  idOf: (item: T) => string,
): T[] {
  const preferred = (item: T) => defaultAccountId != null && idOf(item) === defaultAccountId;
  return [...items].sort(
    (a, b) => Number(preferred(b)) - Number(preferred(a)) || compareOptionNames(a.name, b.name),
  );
}
