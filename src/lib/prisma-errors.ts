export function isPrismaUniqueConstraintOn(error: unknown, field: string): boolean {
  const failure = error as {
    code?: string;
    meta?: {
      target?: string[] | string;
      driverAdapterError?: { cause?: { constraint?: { fields?: string[] } } };
    };
  };
  if (failure?.code !== "P2002") return false;
  const fields = failure.meta?.driverAdapterError?.cause?.constraint?.fields;
  if (fields?.some((column) => column.replace(/^"|"$/g, "") === field)) return true;
  return failure.meta?.target?.includes(field) ?? false;
}
