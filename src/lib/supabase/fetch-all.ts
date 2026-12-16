const PAGE_SIZE = 1000;

type PageResult<T> = { data: T[] | null; error: any };

/**
 * Supabase returns at most 1000 rows per request, even with a larger .limit().
 * Reads every page. The query must have a unique sort (end with .order('id'))
 * or rows can be skipped between pages. Throws if any page fails, so callers
 * never treat a partial result as complete.
 */
export async function fetchAllRows<T = any>(
  getPage: (from: number, to: number) => PromiseLike<PageResult<T>>
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await getPage(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}
