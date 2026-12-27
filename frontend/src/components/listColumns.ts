/** Give narrow layouts a label for each value without duplicating table contents. */
export function listColumns<T extends { title?: unknown }>(columns: T[]): T[] {
    return columns.map(column => ({
        ...column,
        onCell: () => ({ 'data-label': typeof column.title === 'string' ? column.title : '' }),
    }));
}
