import * as React from 'react';
import { Pagination } from 'antd';

type Props<T> = {
  items: readonly T[];
  pageSize: number;
  children: (page: readonly T[]) => React.ReactNode;
};

/** Keep the pager above the results so changing pages leaves the controls in place. */
export function PagedList<T>({ items, pageSize, children }: Props<T>) {
  const [requested, setRequested] = React.useState(1);
  const current = Math.min(requested, Math.max(1, Math.ceil(items.length / pageSize)));
  const offset = (current - 1) * pageSize;
  return (
    <>
      {items.length > pageSize && (
        <Pagination className="as-pager" size="small" showSizeChanger={false} showLessItems
          current={current} pageSize={pageSize} total={items.length} onChange={setRequested} />
      )}
      {children(items.slice(offset, offset + pageSize))}
    </>
  );
}
