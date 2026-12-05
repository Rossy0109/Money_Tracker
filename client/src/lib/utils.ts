import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const bdt = (value: number | string | null | undefined) => {
  const n = Number(value ?? 0);
  return `৳ ${new Intl.NumberFormat("bn-BD", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number.isFinite(n) ? n : 0)}`;
};

/**
 * Money in integer paisa (1/100 of a BDT taka). Accumulate in paisa; convert
 * to display value with `bdtPaisa`. Non-numeric input reads as 0.
 */
export const toPaisa = (value: number | string | null | undefined): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

/** Formats integer paisa as Bengali-digit money with the ৳ prefix. */
export const bdtPaisa = (paisa: number): string => bdt(Math.round(paisa) / 100);

export const dateText = (value: Date | string) =>
  new Intl.DateTimeFormat("bn-BD", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(value));

export const monthText = (key: string) =>
  new Intl.DateTimeFormat("bn-BD", { month: "short" }).format(
    new Date(`${key}-01T12:00:00Z`)
  );
